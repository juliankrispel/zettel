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

/**
 * Day rules (spec §5): "a hairline with 'Tuesday 2 September' / 'Today' between days." A key
 * that groups two timestamps into the same day, or separates them, keyed on the UTC calendar
 * date -- the same timezone `formatClaimedTime`'s own weekday branch already uses, so a turn's
 * day boundary and its weekday name never disagree about what "today" means.
 */
export const dayKeyOf = (time: number): string => new Date(time).toISOString().slice(0, 10);

const DAY_WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" });
const DAY_MONTH = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });

/**
 * The day-rule's own text. `Intl`'s en-US long form reads "Tuesday, September 2" -- month before
 * day, with a comma -- which is not what spec §5 asks for ("Tuesday 2 September"). Assembled by
 * hand from the weekday and month names plus `getUTCDate()` rather than trusted from a locale
 * formatter's ordering.
 */
export const dayLabelOf = (time: number, now: number = Date.now()): string =>
  dayKeyOf(time) === dayKeyOf(now)
    ? "Today"
    : `${DAY_WEEKDAY.format(new Date(time))} ${new Date(time).getUTCDate()} ${DAY_MONTH.format(new Date(time))}`;

/** Clock and day boundaries use the same UTC calendar. */
export const clockTime = (time: number | undefined): string =>
  time === undefined ? "" : new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
  }).format(time);
