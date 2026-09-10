// The butler POST queue for the Newsprint page: FIFO retry until delivered (409 counts as
// delivered — the record already holds the name), and an unload flush through sendBeacon.
// Moved home from tools/collab-proto/web in row 74 — Newsprint was always its one consumer.
export interface WireFile {
  readonly name: string;
  readonly json: string;
}

export interface ReliablePostOptions {
  /**
   * The record server this queue posts to, ASKED rather than held.
   *
   * The poster outlives any one record -- it is built once for the page, so that a burst still
   * undelivered when the reader navigates is not thrown away -- and a base captured at
   * construction would send every later write to the record the page happened to boot in. The
   * question is answered per FILE, at `post()` (see there): a transaction minted in one record
   * belongs to that record's server whatever the page is showing by the time it lands.
   */
  readonly butler: () => string;
  readonly fetch?: typeof fetch;
  readonly sendBeacon?: (url: string, data: BodyInit) => boolean;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly onFailing?: (reason: string, pendingCount: number) => void;
  readonly onHealthy?: () => void;
  readonly onStale?: (reason: string) => void;
}

export interface ReliablePoster {
  post(file: WireFile): void;
  flushForUnload(): void;
  pendingCount(): number;
}

const txnUrl = (butler: string, file: WireFile): string =>
  `${butler}/txn?name=${encodeURIComponent(file.name)}`;

/**
 * One queued write, and the server it was minted for.
 *
 * THE ADDRESS TRAVELS WITH THE FILE. A retry can outlive the record that produced the write --
 * the butler is down for two seconds and the reader moves on -- and resolving the base at SEND
 * time would then deliver record A's transaction into record B, which is the worst outcome this
 * page has available. Resolved once, at `post()`, while the record that minted it is still the
 * one on screen.
 */
interface Queued { readonly file: WireFile; readonly url: string }

export const createReliablePoster = (opts: ReliablePostOptions): ReliablePoster => {
  const fetchImpl = opts.fetch ?? fetch;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));

  const undelivered: Queued[] = [];
  let draining = false;
  let stale = false;
  let retryTimer: unknown = null;

  const send = async (queued: Queued): Promise<{ ok: true } | { ok: false; reason: string; stale?: boolean }> => {
    let res: Response;
    try {
      res = await fetchImpl(queued.url, { method: "POST", body: queued.file.json });
    } catch {
      // THE ALARM NAMES THE SERVER THIS WRITE WAS ADDRESSED TO, which is the one on the queued
      // URL -- not `opts.butler()`, which after a navigation answers with the record now on
      // screen and would report the wrong address for a write bound for the previous one. This
      // was the last place in this file that resolved the base at send time.
      return { ok: false, reason: `the record server at ${new URL(queued.url).origin} is not answering` };
    }
    if (res.ok || res.status === 409) return { ok: true };
    const detail = await res.text().catch(() => "");
    return { ok: false, stale: res.status === 412, reason: `the record server refused this write (${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""})` };
  };

  const drain = async (): Promise<void> => {
    if (draining || stale) return;
    draining = true;
    try {
      while (undelivered.length > 0) {
        const result = await send(undelivered[0]!);
        if (!result.ok) {
          if (result.stale) {
            stale = true;
            opts.onStale?.(result.reason);
            return;
          }
          opts.onFailing?.(result.reason, undelivered.length);
          if (retryTimer === null) retryTimer = setTimer(() => { retryTimer = null; void drain(); }, 2000);
          return;
        }
        undelivered.shift();
      }
      opts.onHealthy?.();
    } finally {
      draining = false;
    }
  };

  return {
    post(file) {
      // THE ONE PLACE THE BASE IS READ. See `Queued`.
      undelivered.push({ file, url: txnUrl(opts.butler(), file) });
      void drain();
    },
    flushForUnload() {
      if (stale) return;
      const beacon = opts.sendBeacon ?? globalThis.navigator?.sendBeacon?.bind(globalThis.navigator);
      if (!beacon) return;
      while (undelivered.length > 0) {
        const queued = undelivered[0]!;
        if (!beacon(queued.url, queued.file.json)) return;
        undelivered.shift();
      }
    },
    pendingCount: () => undelivered.length,
  };
};
