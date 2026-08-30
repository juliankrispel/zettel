// Where the front door learns which book to reopen. The KEY string is duplicated in
// tools/butler/src/front-door.ts (LAST_RECORD_KEY there) because the butler is standalone and
// imports nothing from this package at runtime; a butler test imports BOTH and pins them equal.
//
// Keyed by record NAME, and that is a decision on the record, not an oversight (spec § 4): a
// renamed record loses last-visited continuity and the door falls through to most-recently-
// active — the same fallback as deletion. The future fix is keying by recordId once the shelf
// JSON exposes the birth identity.
export const LAST_RECORD_KEY = "newsprint:last-record";

/** Absorbs storage refusals: a barred localStorage costs continuity, never the boot. */
export const rememberLastRecord = (storage: Pick<Storage, "setItem">, name: string): void => {
  try { storage.setItem(LAST_RECORD_KEY, name); } catch {}
};
