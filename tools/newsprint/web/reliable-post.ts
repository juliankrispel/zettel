// The butler POST queue for the Newsprint page: FIFO retry until delivered (409 counts as
// delivered — the record already holds the name), and an unload flush through sendBeacon.
// Moved home from tools/collab-proto/web in row 74 — Newsprint was always its one consumer.
export interface WireFile {
  readonly name: string;
  readonly json: string;
}

export interface ReliablePostOptions {
  readonly butler: string;
  readonly fetch?: typeof fetch;
  readonly sendBeacon?: (url: string, data: BodyInit) => boolean;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly onFailing?: (reason: string, pendingCount: number) => void;
  readonly onHealthy?: () => void;
}

export interface ReliablePoster {
  post(file: WireFile): void;
  flushForUnload(): void;
  pendingCount(): number;
}

const txnUrl = (butler: string, file: WireFile): string =>
  `${butler}/txn?name=${encodeURIComponent(file.name)}`;

export const createReliablePoster = (opts: ReliablePostOptions): ReliablePoster => {
  const fetchImpl = opts.fetch ?? fetch;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));

  const undelivered: WireFile[] = [];
  let draining = false;
  let retryTimer: unknown = null;

  const send = async (file: WireFile): Promise<{ ok: true } | { ok: false; reason: string }> => {
    let res: Response;
    try {
      res = await fetchImpl(txnUrl(opts.butler, file), { method: "POST", body: file.json });
    } catch {
      return { ok: false, reason: `the record server at ${opts.butler} is not answering` };
    }
    if (res.ok || res.status === 409) return { ok: true };
    const detail = await res.text().catch(() => "");
    return { ok: false, reason: `the record server refused this write (${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""})` };
  };

  const drain = async (): Promise<void> => {
    if (draining) return;
    draining = true;
    try {
      while (undelivered.length > 0) {
        const result = await send(undelivered[0]!);
        if (!result.ok) {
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
      undelivered.push(file);
      void drain();
    },
    flushForUnload() {
      const beacon = opts.sendBeacon ?? globalThis.navigator?.sendBeacon?.bind(globalThis.navigator);
      if (!beacon) return;
      while (undelivered.length > 0) {
        const file = undelivered[0]!;
        if (!beacon(txnUrl(opts.butler, file), file.json)) return;
        undelivered.shift();
      }
    },
    pendingCount: () => undelivered.length,
  };
};
