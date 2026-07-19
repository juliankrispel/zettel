import { apply, rebase, materialize, resolveAnchor, anchorAt, positionCount, attributesAt, tableCells, type Doc, type Transaction } from "@zettel/model";
import { project } from "@zettel/projection";

export const convergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  if (materialize(left) !== materialize(right))
    throw new Error(`divergence:\n  L=${JSON.stringify(materialize(left))}\n  R=${JSON.stringify(materialize(right))}`);
};

// Attrs are an unordered set of key/value pairs (attributesAt builds the output object by
// iterating a Map whose insertion order is an incidental artifact of merge order, not part
// of the contract), so compare with a key-sorted stringify rather than plain JSON.stringify
// — otherwise two docs with identical attrs but different internal merge order would report
// a spurious "divergence" that isn't one.
const stableStringify = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`; // preserve order, normalize element object keys
  if (v && typeof v === "object") {
    const keys = Object.keys(v as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

export const markConvergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  const n = Math.min(positionCount(left), positionCount(right));
  for (let o = 0; o < n; o++) {
    const a = attributesAt(left, o), b = attributesAt(right, o);
    if (stableStringify(a) !== stableStringify(b))
      throw new Error(`mark divergence at ${o}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  }
};

// Stronger than a consistency check: adds a true round-trip ORACLE (an
// independently-known expected value k) on top of cross-order consistency,
// over both anchor biases.
export const anchorStability = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const n = positionCount(base);
  if (n === 0) return;
  const reachable = [
    apply(apply(base, t1), rebase(t2, t1)),
    apply(apply(base, t2), rebase(t1, t2)),
  ];
  for (const bias of ["before", "after"] as const) {
    // (a) cross-order consistency: an anchor built on the base resolves identically in both orders
    const anc = anchorAt(base, Math.floor(n / 2), bias);
    const l = resolveAnchor(reachable[0]!, anc);
    const r = resolveAnchor(reachable[1]!, anc);
    if (l !== r) throw new Error(`anchor divergence (${bias}): ${l} != ${r}`);
    // (b) round-trip oracle: on any reachable doc, anchorAt(d,k,bias) resolves back to k
    for (const d of reachable) {
      const m = positionCount(d);
      for (let k = 0; k <= m; k++)
        if (resolveAnchor(d, anchorAt(d, k, bias)) !== k)
          throw new Error(`anchor round-trip (${bias}) broke at k=${k}`);
    }
  }
};

export const projectionTotality = (base: Doc, t1: Transaction, t2: Transaction): void => {
  // Cover every reachable state, including BOTH rebase orders. (At M0 project() has
  // no throwing path, so this is forward-looking insurance for Slice 4's corrections.)
  const states = [
    base,
    apply(base, t1),
    apply(base, t2),
    apply(apply(base, t1), rebase(t2, t1)),
    apply(apply(base, t2), rebase(t1, t2)),
  ];
  for (const d of states) {
    try { project(d); } catch (e) { throw new Error(`projection threw: ${(e as Error).message}`); }
  }
};

// Deep materialize: parent text + every slot's text, recursively — a total content fingerprint
// (island atoms without slots, and inline-object atoms, both render as the placeholder glyph).
const deepMaterialize = (d: Doc): string =>
  d.runs.map((r) => r.kind === "text" ? r.text : r.kind === "island"
    ? `[${Object.entries(r.slots).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, s]) => `${k}:${deepMaterialize(s)}`).join(",")}]` : "￼").join("");

export const nestedConvergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = deepMaterialize(apply(apply(base, t1), rebase(t2, t1)));
  const right = deepMaterialize(apply(apply(base, t2), rebase(t1, t2)));
  if (left !== right) throw new Error(`nested divergence:\n  L=${left}\n  R=${right}`);
};

export const tableConvergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const grid = (d: Doc) => {
    const isl = d.runs.find((r) => r.kind === "island" && r.islandType === "table");
    if (!isl || isl.kind !== "island") return "no-table";
    const { rowIds, colIds } = isl.props as unknown as { rowIds: { agent: string; counter: number }[]; colIds: { agent: string; counter: number }[] };
    return `${rowIds.map((p) => `${p.agent}:${p.counter}`).join(",")}|${colIds.map((p) => `${p.agent}:${p.counter}`).join(",")}|${tableCells(isl).length}`;
  };
  const l = grid(apply(apply(base, t1), rebase(t2, t1)));
  const r = grid(apply(apply(base, t2), rebase(t1, t2)));
  if (l !== r) throw new Error(`table divergence: ${l} != ${r}`);
};

export const islandTotality = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const states = [base, apply(base, t1), apply(base, t2),
    apply(apply(base, t1), rebase(t2, t1)), apply(apply(base, t2), rebase(t1, t2))];
  for (const d of states)
    try { project(d); } catch (e) { throw new Error(`projection threw on island doc: ${(e as Error).message}`); }
};

// Like projectionTotality, but exercised against arbMarkerBase's weird trees (orphans,
// cycles, self-parents, invalid nesting) plus concurrent block-attribute (turnInto/indent)
// edits — the risk surface introduced by Slice 4's corrections.
export const projectionTotalityRich = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const states = [
    base,
    apply(base, t1),
    apply(base, t2),
    apply(apply(base, t1), rebase(t2, t1)),
    apply(apply(base, t2), rebase(t1, t2)),
  ];
  for (const d of states) {
    try { project(d); } catch (e) { throw new Error(`projection threw on marker doc: ${(e as Error).message}`); }
  }
};

// Same doc -> identical corrected tree (determinism sanity); and both rebase orders
// yield the same projected tree (correction determinism under concurrency).
// stableStringify (sorted keys) guards against merge-order-dependent Attrs key order
// once inline marks land on projected text nodes; today attrs are {} but this is future-proof.
const treeString = (d: Doc): string => stableStringify(project(d));
export const correctionDeterminism = (base: Doc, t1: Transaction, t2: Transaction): void => {
  if (treeString(base) !== treeString(base)) throw new Error("projection not deterministic"); // sanity
  const l = treeString(apply(apply(base, t1), rebase(t2, t1)));
  const r = treeString(apply(apply(base, t2), rebase(t1, t2)));
  if (l !== r) throw new Error(`projected-tree divergence:\n L=${l}\n R=${r}`);
};

export const invariants = (base: Doc, t1: Transaction, t2: Transaction): void => {
  // Check both rebase orders: no zero-length text run may survive recompress.
  const docs = [apply(apply(base, t1), rebase(t2, t1)), apply(apply(base, t2), rebase(t1, t2))];
  for (const d of docs)
    for (const r of d.runs)
      if (r.kind === "text" && r.text.length === 0) throw new Error("empty text run survived recompress");
};
