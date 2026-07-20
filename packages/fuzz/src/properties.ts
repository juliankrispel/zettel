import { apply, rebase, materialize, resolveAnchor, anchorAt, positionCount, attributesAt, tableCells, spliceAt, revive, tx, type Doc, type Transaction, type PositionId } from "@zettel/model";
import { project } from "@zettel/projection";

export const convergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  if (materialize(left) !== materialize(right))
    throw new Error(`divergence:\n  L=${JSON.stringify(materialize(left))}\n  R=${JSON.stringify(materialize(right))}`);
};

// Applies transactions in the given order, rebasing each one over every already-applied
// (and already-rebased) predecessor in turn — the standard sequential-OT composition:
// rt_i = rebase(rebase(...rebase(t_i, rt_1), rt_2)..., rt_{i-1}); acc = apply(acc, rt_i).
const applyInOrder = (base: Doc, order: Transaction[]): Doc => {
  let acc = base;
  const appliedRebased: Transaction[] = [];
  for (const t of order) {
    let rt = t;
    for (const prev of appliedRebased) rt = rebase(rt, prev);
    acc = apply(acc, rt);
    appliedRebased.push(rt);
  }
  return acc;
};

// Fugue's "maximal non-interleaving": convergence alone only asserts every application order
// AGREES; it does not assert they agree on something SENSIBLE. Two-or-more agents concurrently
// inserting distinct multi-char blocks at the SAME anchor could converge to shredded garbage
// ("HWeolrllod") while still satisfying convergence. This asserts each agent's block survives
// as a contiguous substring, in multiple interleaving orders, and that those orders converge.
export const nonInterleaving = (base: Doc, t1: Transaction, t2: Transaction, t3: Transaction): void => {
  const applyAll = (order: Transaction[]): string => materialize(applyInOrder(base, order));
  const orders = [[t1, t2, t3], [t3, t2, t1], [t2, t3, t1]];
  const results = orders.map(applyAll);
  for (const s of results) {
    for (const block of ["AAA", "BBB", "CCC"])
      if (!s.includes(block)) throw new Error(`interleaved: ${JSON.stringify(s)} shreds ${block}`);
  }
  const [first, ...rest] = results;
  for (const s of rest)
    if (s !== first) throw new Error(`order divergence:\n  ${results.map((r) => JSON.stringify(r)).join("\n  ")}`);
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
  [...d.store.runs()].map((r) => r.kind === "text" ? r.text : r.kind === "island"
    ? `[${Object.entries(r.slots).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, s]) => `${k}:${deepMaterialize(s)}`).join(",")}]` : "￼").join("");

export const nestedConvergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const left = deepMaterialize(apply(apply(base, t1), rebase(t2, t1)));
  const right = deepMaterialize(apply(apply(base, t2), rebase(t1, t2)));
  if (left !== right) throw new Error(`nested divergence:\n  L=${left}\n  R=${right}`);
};

export const tableConvergence = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const grid = (d: Doc) => {
    const isl = [...d.store.runs()].find((r) => r.kind === "island" && r.islandType === "table");
    if (!isl || isl.kind !== "island") return "no-table";
    const { rowIds, colIds } = isl.props as unknown as { rowIds: { agent: string; counter: number }[]; colIds: { agent: string; counter: number }[] };
    return `${rowIds.map((p) => `${p.agent}:${p.counter}`).join(",")}|${colIds.map((p) => `${p.agent}:${p.counter}`).join(",")}|${tableCells(isl).length}`;
  };
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  if (grid(left) !== grid(right)) throw new Error(`table divergence: ${grid(left)} != ${grid(right)}`);
  // Also compare the FULL projected tree — catches divergence in island `props` (e.g. the
  // deletedRows/deletedCols tombstone set) that the live grid fingerprint alone would miss.
  if (stableStringify(project(left)) !== stableStringify(project(right)))
    throw new Error(`table projected-tree divergence:\n L=${stableStringify(project(left))}\n R=${stableStringify(project(right))}`);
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

// Corpus-wide id-uniqueness (Task 6, pin d) — the gate that should have existed since
// M0. Walk the FULL atom space (live AND dead), recursing into island slot docs, and
// assert no PositionId occurs more than once. Liveness is now a non-monotone LWW register:
// a delete tombstones a position and a revive brings the SAME id back — so an insert must
// NEVER re-mint an id that already exists as a tombstone (that was the original delete→undo
// bug). This invariant is exactly what would have caught it, wired below into every
// reachable doc of the convergence/differential corpora.
const collectIds = (doc: Doc, seen: Map<string, number>): void => {
  for (const r of doc.store.runs()) {
    if (r.kind === "text") {
      for (let i = 0; i < r.text.length; i++) {
        const k = `${r.startId.agent}:${r.startId.counter + i}`;
        seen.set(k, (seen.get(k) ?? 0) + 1);
      }
    } else {
      const k = `${r.id.agent}:${r.id.counter}`;
      seen.set(k, (seen.get(k) ?? 0) + 1);
      if (r.kind === "island") for (const slot of Object.values(r.slots)) collectIds(slot, seen);
    }
  }
};

export const idUniqueness = (doc: Doc): void => {
  const seen = new Map<string, number>();
  collectIds(doc, seen);
  const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k}×${n}`);
  if (dupes.length) throw new Error(`id-uniqueness violated: ${dupes.join(", ")}`);
};

// Every reachable doc (base, either single edit, and BOTH rebase orders) must satisfy
// id-uniqueness. Companion to projectionTotality — same reachable-state coverage.
export const idUniquenessReachable = (base: Doc, t1: Transaction, t2: Transaction): void => {
  const states = [
    base,
    apply(base, t1),
    apply(base, t2),
    apply(apply(base, t1), rebase(t2, t1)),
    apply(apply(base, t2), rebase(t1, t2)),
  ];
  for (const d of states) idUniqueness(d);
};

// Durable gate (Task 6 — liveness register THROUGH rebase). Two concurrent deletes of the
// SAME single position with different `livenessId`s, then a revive carrying a third id.
// Liveness is a pidCompare-MAX LWW register resolved at the applySplice layer, so the
// surviving register value — and therefore whether the revive wins — must be independent of
// which delete `rebase` happened to fold in first. This asserts BOTH rebase orders converge
// on `materialize` AND on id-uniqueness. Guards against rebaseSplice ever again dropping a
// delete/revive's register write (the "first-applied, not LWW-max" divergence).
export const reviveRegisterConvergence = (
  base: Doc, p: PositionId, delId1: PositionId, delId2: PositionId, reviveId: PositionId,
): void => {
  const t1 = tx({ origin: "a", agent: "a" }, spliceAt(base, 0, 1, undefined, undefined, undefined, delId1));
  const t2 = tx({ origin: "b", agent: "b" }, spliceAt(base, 0, 1, undefined, undefined, undefined, delId2));
  const t3 = tx({ origin: "c", agent: "c" }, revive(base, [p], reviveId));
  const orderA = apply(apply(apply(base, t1), rebase(t2, t1)), t3);
  const orderB = apply(apply(apply(base, t2), rebase(t1, t2)), t3);
  if (materialize(orderA) !== materialize(orderB))
    throw new Error(`revive-register divergence:\n  A=${JSON.stringify(materialize(orderA))}\n  B=${JSON.stringify(materialize(orderB))}`);
  idUniqueness(orderA);
  idUniqueness(orderB);
};

export const invariants = (base: Doc, t1: Transaction, t2: Transaction): void => {
  // Check both rebase orders: no zero-length text run may survive recompress.
  const docs = [apply(apply(base, t1), rebase(t2, t1)), apply(apply(base, t2), rebase(t1, t2))];
  for (const d of docs)
    for (const r of d.store.runs())
      if (r.kind === "text" && r.text.length === 0) throw new Error("empty text run survived recompress");
};
