// PLANTED NON-OFFENDER -- markOps CONSTRUCTION, verbatim in shape from comments.ts. These are
// WRITES. The scanner must count ZERO here.
declare const markSpecs: readonly { from: number }[];
declare const blockKindMarks: (...a: unknown[]) => unknown[];
type MarkChange = { readonly from: number };
export const build = (): unknown[] => {
  const markOps: MarkChange[] = markSpecs.map((m) => ({ from: m.from }));
  markOps.push(...(blockKindMarks() as MarkChange[]));
  // the slot's own `markOps`, then isLiveClaim per op -- prose, not a read
  return markOps;
};
