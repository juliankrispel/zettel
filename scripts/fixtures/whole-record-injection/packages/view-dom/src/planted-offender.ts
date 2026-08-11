// PLANTED OFFENDER -- scanned, never imported. Two banned names, three sites, one line carrying two.
declare const doc: { store: { runs(): Iterable<unknown>; chunks(): Iterable<unknown> }; markOps: readonly unknown[] };
export const planted = (): number =>
  [...doc.store.runs()].length + doc.markOps.length + [...doc.store.chunks()].length;
