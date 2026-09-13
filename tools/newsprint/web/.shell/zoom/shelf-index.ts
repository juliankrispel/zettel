// THE RECORD INDEX, WITHOUT THE SHELF.
//
// `bootShell` resolves every `[[record]]` link against a shelf index, and it reads that index from
// the `ShelfMount` it is handed. The classic page hands it `mountShelf()`, which is the shelf's whole
// UI -- dialog, search, filters, the "new record" form -- and the index comes along with it. The zoom
// page deliberately mounts no shelf (its own sidebar replaced it), so it handed `bootShell` nothing,
// `shelfIndex` stayed null, and every record link on the page rendered as unresolved. Measured on
// main with the classic suite's own fixture: the same `[[other]]` was `.record-link` on the classic
// page and `.record-link-dangling` on the zoom page.
//
// So this is the INDEX HALF of `ShelfMount` and nothing else. The methods `bootShell` calls split
// cleanly: `currentIndex` / `onIndex` / `refresh` / `invalidate` are the index and are real here;
// `onWaiting` / `openWaiting` / `close` / `setCurrent` / `setRecordClick` are the shelf's UI, which
// this page has none of, and are inert -- the zoom sidebar carries its own owed signal and its own
// record navigation.
//
// The reader is the shelf's own `fetchIndex`, not a second one, so both pages validate the same list
// the same way. It comes from `shelf-contract.ts`, NOT `shelf.ts`: the zoom page's import fence
// guarantees no zoom module is a parent of `shelf.ts`, and this module keeps that true.

import { fetchIndex, type IndexAnswer, type ShelfMount } from "../shelf-contract.ts";

export interface ShelfIndexOptions {
  readonly origin: string;
  readonly fetch?: typeof fetch;
}

export const mountShelfIndex = (opts: ShelfIndexOptions): ShelfMount => {
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const listeners = new Set<(index: IndexAnswer) => void>();
  let last: IndexAnswer | null = null;
  let etag: string | null = null;
  let reading: Promise<void> | null = null;
  let invalidations = 0;
  let destroyed = false;

  const publish = (index: IndexAnswer): void => {
    if (JSON.stringify(index) === JSON.stringify(last)) return;
    last = index;
    for (const listener of listeners) listener(index);
  };

  const refresh = (): Promise<void> => {
    if (reading !== null) return reading;
    const started = invalidations;
    reading = fetchIndex(opts.origin, doFetch, etag, false).then((read) => {
      if (destroyed) return;
      if (read.kind === "unchanged") { etag = read.etag ?? etag; return; }
      if (read.kind === "changed") { etag = read.etag; publish(read.index); return; }
      // A FAILED READ KEEPS THE LAST GOOD LIST rather than replacing it with an empty one -- the same
      // rule the shelf applies. An empty index would turn every resolved link back into an unresolved
      // one on a transient network error, which is a lie about the records rather than about the network.
      if (last === null || last.error !== undefined) publish({ docs: [], error: read.error });
    }).finally(() => {
      reading = null;
      if (!destroyed && started !== invalidations) void refresh();
    });
    return reading;
  };

  return {
    currentIndex: () => last,
    onIndex(listener) {
      listeners.add(listener);
      if (last !== null) listener(last);
      return () => { listeners.delete(listener); };
    },
    refresh,
    // Something changed the set of records (a birth, a rename): read again, and if a read is already
    // in flight, read once more after it -- the in-flight one may predate the change.
    invalidate() {
      invalidations++;
      void refresh();
    },
    // ---- the shelf's UI, which this page does not have ----
    onWaiting: () => () => {},
    openWaiting: () => {},
    setCurrent: () => {},
    setRecordClick: () => {},
    close: () => {},
    destroy() {
      destroyed = true;
      listeners.clear();
    },
  };
};
