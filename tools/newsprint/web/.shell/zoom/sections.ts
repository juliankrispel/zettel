// tools/newsprint/web/.shell/zoom/sections.ts
//
// ONE LEVEL OF SECTIONS, read from the arrangement the server already serves (`shelf.zettel`:
// a heading opens a group, the `[[links]]` beneath it are its members).
//
// FLAT, DELIBERATELY. `ArrangedGroup` carries a heading `level` of 1-3, and the shelf ignores it:
// a nested tree makes an indent mean two things at once -- "inside a group" and "inside this
// record's outline" -- and the record's outline already owns that meaning under the current row.
// Nesting waits until real use asks for it (change-awareness spec, decision 8).
//
// COLLAPSE IS A PREFERENCE, NOT A LEDGER. It says how this person likes their shelf, never what
// they have read; the attention ledger remains the only record of that (ONE LEDGER).
import type { ArrangedGroup } from "../../documents.ts";
import type { Mark } from "./record-marks.ts";

export interface Section {
  readonly name: string;
  /** Shelf names, in the SHELF's order (activity), not the arrangement's. */
  readonly records: readonly string[];
}

const KEY = "colophon:sections:v1";

/**
 * Sections, and everything that belongs to none.
 *
 * A member that did not resolve to a record on this shelf is not drawn: `ambiguous` and
 * `dangling` are the server's way of saying it could not name one record, and a heading that
 * would draw nothing is not drawn either. A record claimed by two sections appears under the
 * first, once -- a shelf row is a place, and the same record in two places is two claims about
 * where it lives.
 */
export const sectionsFrom = (
  groups: readonly ArrangedGroup[],
  records: readonly string[],
): { readonly sections: readonly Section[]; readonly ungrouped: readonly string[] } => {
  const onShelf = new Set(records);
  const placed = new Set<string>();
  const sections: Section[] = [];
  for (const group of groups) {
    const named = new Set<string>();
    for (const member of group.members) {
      const record = member.outcome === "resolved" ? member.record ?? member.name : null;
      if (record === null || !onShelf.has(record) || placed.has(record)) continue;
      named.add(record);
      placed.add(record);
    }
    if (named.size === 0) continue;
    sections.push({ name: group.title, records: records.filter((record) => named.has(record)) });
  }
  return { sections, ungrouped: records.filter((record) => !placed.has(record)) };
};

/**
 * What a collapsed section still says about its members.
 *
 * `unknown` is the floor, not the ceiling: a section of rows whose ledger could not be read says
 * "unknown" rather than inventing news, but one readable "changed" among them is still news and
 * outranks it.
 */
export const rollUp = (
  marks: readonly Mark[],
  waiting: readonly boolean[],
): { readonly mark: Mark; readonly waiting: boolean } => {
  const has = (mark: Mark): boolean => marks.includes(mark);
  const mark: Mark = has("new") ? "new"
    : has("changed") ? "changed"
      : has("quiet") ? "quiet"
        : has("unknown") ? "unknown"
          : "quiet";
  return { mark, waiting: waiting.some(Boolean) };
};

const store = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** Section names this device keeps collapsed. Storage it cannot use means everything is open. */
export const collapsed = (storage: Storage | null = store()): ReadonlySet<string> => {
  try {
    const raw = storage?.getItem(KEY);
    if (raw === null || raw === undefined) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === "string") : []);
  } catch {
    return new Set();
  }
};

export const setCollapsed = (name: string, value: boolean, storage: Storage | null = store()): void => {
  try {
    const next = new Set(collapsed(storage));
    if (value) next.add(name); else next.delete(name);
    storage?.setItem(KEY, JSON.stringify([...next]));
  } catch {
    // A preference that cannot be saved is a preference that does not persist, never a failure to
    // draw the shelf.
  }
};
