// PLANTED OFFENDER -- scanned, never imported. Three banned whole-record doors, one line carrying all three.
declare const doc: { store: { runs(): Iterable<unknown>; chunks(): Iterable<unknown> }; marks: { ops(): Iterable<unknown> } };
export const planted = (): number =>
  [...doc.store.runs()].length + [...doc.marks.ops()].length + [...doc.store.chunks()].length;
