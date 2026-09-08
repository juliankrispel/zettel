// Times for turns. `Reply` carries none -- time is a claim in the transaction envelope, so it
// comes from the attribution index built over the record's txn files.

import { parsePositionId } from "@zettel/model";
import { createAttributionIndexCache, formatClaimedTime, idKey } from "../../../attribution.ts";

export const createTimeLookup = () => {
  const cache = createAttributionIndexCache();
  let index = cache([]);
  return {
    refresh(files: readonly { readonly json: string }[]): void { index = cache(files); },
    /**
     * A reply handle is `counter.base64(agent)`; the index is keyed `agent:counter`. They are
     * different strings, so this MUST go through `idKey(parsePositionId(...))` -- the same route
     * `margin.ts:997` takes. A malformed handle is `undefined`, never a throw: one bad handle
     * must not take the page down.
     */
    of(handle: string): number | undefined {
      try {
        return index.byId.get(idKey(parsePositionId(handle)))?.time;
      } catch {
        return undefined;
      }
    },
  };
};

export const shortTime = (time: number | undefined, now: number = Date.now()): string =>
  formatClaimedTime(time, now, "coarse").text;
