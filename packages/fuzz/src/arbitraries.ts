import fc from "fast-check";
import { pid, text, marker, doc, spliceAt, tx, positionCount, addMark, removeMark, type Doc, type Run, type Transaction } from "@zettel/model";

// Build a base doc: alternating paragraph markers and short text, ids from agent "base".
// Filtered to be non-empty so every generated pair exercises the delete/anchor paths
// with real content (an empty base collapses del ranges and skips the anchor check).
export const arbBaseDoc: fc.Arbitrary<Doc> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{0,4}$/) }), { minLength: 1, maxLength: 6 })
  .map((parts) => {
    const runs: Run[] = [];
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else if (p.s.length) { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return doc(...runs);
  })
  .filter((d) => positionCount(d) > 0);

const MARK_TYPES = ["bold", "link"] as const;

// Splice-or-mark op generator: yields either a splice transaction or a mark
// (add/remove) transaction. Mark ops use pid(agent, 100) as the mark-op id,
// distinct from splice-inserted position ids which use pid(agent, 0).
const arbEdit = (base: Doc, agent: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  const spliceArb = fc.record({
    at: fc.integer({ min: 0, max: n }),
    del: fc.integer({ min: 0, max: Math.min(3, n) }),
    ins: fc.stringMatching(/^[A-Z]{0,3}$/),
  }).map(({ at, del, ins }) => {
    const offset = Math.min(at, n);
    const delCount = Math.min(del, n - offset);
    const content = ins.length ? [text(pid(agent, 0), ins)] : undefined;
    return tx({ origin: agent, agent }, spliceAt(base, offset, delCount, content));
  });
  const markArb = fc.record({
    from: fc.integer({ min: 0, max: n }),
    span: fc.integer({ min: 0, max: n }),
    type: fc.constantFrom(...MARK_TYPES),
    remove: fc.boolean(),
  }).map(({ from, span, type, remove }) => {
    const a = Math.min(from, n), b = Math.min(from + span, n);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const id = pid(agent, 100); // distinct from any splice-inserted position id
    const change = remove
      ? removeMark(base, lo, hi, type, id)
      : addMark(base, lo, hi, type, id, type === "link" ? "u" : true);
    return tx({ origin: agent, agent }, change);
  });
  return n === 0 ? spliceArb : fc.oneof(spliceArb, markArb);
};

export const arbConcurrentPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbEdit(base, "a"), arbEdit(base, "b"));
