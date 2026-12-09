// PLANTED NON-OFFENDER -- scanned, never imported. markOps CONSTRUCTION and a local push: writes, not reads.
declare const markSpecs: readonly { from: number; to: number; type: string; value: unknown }[];
declare const addMark: (...a: unknown[]) => unknown;
declare const postSlot: unknown, alloc: { alloc(n: number): unknown[] }, path: unknown, op: unknown;
const markOps: unknown[] = markSpecs.map((m) => addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));
markOps.push(op);
export const planted = markOps;
