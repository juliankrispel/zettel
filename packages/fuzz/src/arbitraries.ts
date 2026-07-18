import fc from "fast-check";
import { pid, text, marker, doc, spliceAt, tx, positionCount, type Doc, type Run, type Transaction } from "@zettel/model";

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

const arbSplice = (base: Doc, agent: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  return fc.record({
    at: fc.integer({ min: 0, max: n }),
    del: fc.integer({ min: 0, max: Math.min(3, n) }),
    ins: fc.stringMatching(/^[A-Z]{0,3}$/),
  }).map(({ at, del, ins }) => {
    const offset = Math.min(at, n);
    const delCount = Math.min(del, n - offset);
    const content = ins.length ? [text(pid(agent, 0), ins)] : undefined;
    return tx({ origin: agent, agent }, spliceAt(base, offset, delCount, content));
  });
};

export const arbConcurrentPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbSplice(base, "a"), arbSplice(base, "b"));
