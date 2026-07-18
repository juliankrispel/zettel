import { apply, rebase, materialize, resolveAnchor, anchorAt, positionCount, offsetOf, type Doc, type Transaction } from "@zettel/model";
import { project } from "@zettel/projection";

export const convergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  if (materialize(left) !== materialize(right))
    throw new Error(`divergence:\n  L=${JSON.stringify(materialize(left))}\n  R=${JSON.stringify(materialize(right))}`);
};

export const anchorStability = (base: Doc, t1: Transaction, t2: Transaction): void => {
  if (positionCount(base) === 0) return;
  const a = anchorAt(base, Math.floor(positionCount(base) / 2), "after");
  const left = resolveAnchor(apply(apply(base, t1), rebase(t2, t1)), a);
  const right = resolveAnchor(apply(apply(base, t2), rebase(t1, t2)), a);
  if (left !== right) throw new Error(`anchor divergence: ${left} != ${right}`);
};

export const projectionTotality = (base: Doc, t1: Transaction, t2: Transaction): void => {
  for (const d of [base, apply(base, t1), apply(base, t2), apply(apply(base, t1), rebase(t2, t1))]) {
    try { project(d); } catch (e) { throw new Error(`projection threw: ${(e as Error).message}`); }
  }
};

export const invariants = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const d = apply(apply(base, t1), rebase(t2, t1));
  // every text run has non-empty text; no zero-length runs left after recompress
  for (const r of d.runs)
    if (r.kind === "text" && r.text.length === 0) throw new Error("empty text run survived recompress");
};
