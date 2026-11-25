import { apply, rebase, materialize, resolveAnchor, anchorAt, positionCount, attributesAt, offsetOf, spliceAt, revive, tx, highClock, serialize, deserialize, type Doc, type Transaction, type PositionId } from "@zettel/model";
import { project, type BlockNode, type ChildNode, type ProjTree } from "@zettel/projection";
import { tableCells } from "@zettel/test-islands";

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
export const stableStringify = (v: unknown): string => {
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

// ── correctionLocality (Task 9, §F) ─────────────────────────────────────────────
// An edit whose id-set is DISJOINT from a block B's declared-parent chain must NOT
// change B's corrected parent (ADR 005: orphaned-parent / invalid-nesting only ever
// read a block's OWN blockType/parent and its IMMEDIATE parent's blockType; a cycle
// can ripple further, but only by walking declared `parent` edges — so the declared
// chain below, followed with a cycle guard, is exactly the set of ids an edit would
// have to touch to legitimately move B's corrected parent).
const idKey = (p: PositionId): string => `${p.agent}:${p.counter}`;

// The raw (uncorrected) declared parent of a live marker: a "parent" mark-op
// override if one applies at its offset, else the marker run's own `.parent`
// field — the same fallback `segment.ts` uses to build a RawBlock. Returns
// undefined for a dangling/ghost id or a tombstoned marker (chain walk stops
// there, mirroring how `segment`/`resolveParentDetailed` treat it as unreachable).
const rawParentOf = (doc: Doc, id: PositionId): PositionId | undefined => {
  for (const r of doc.store.runs()) {
    if (r.kind !== "marker" || r.deleted || r.id.agent !== id.agent || r.id.counter !== id.counter) continue;
    const off = offsetOf(doc, id);
    const parentAttr = off === null ? undefined : attributesAt(doc, off)["parent"];
    return parentAttr === "root" ? undefined : (parentAttr as PositionId | undefined) ?? r.parent;
  }
  return undefined;
};

const declaredChain = (doc: Doc, id: PositionId): PositionId[] => {
  const chain: PositionId[] = [id];
  const seen = new Set<string>([idKey(id)]);
  let cur: PositionId | undefined = id;
  while (cur) {
    const p = rawParentOf(doc, cur);
    if (p === undefined || seen.has(idKey(p))) break;
    seen.add(idKey(p));
    chain.push(p);
    cur = p;
  }
  return chain;
};

interface CorrectedEntry { readonly id: PositionId; readonly parent: PositionId | undefined }
const flattenCorrected = (t: ProjTree): CorrectedEntry[] => {
  const out: CorrectedEntry[] = [];
  // A shadow container has no record identity, so it contributes NO entry — the oracle
  // walks through it to its real children, whose corrected parent is still `undefined`
  // (root). That keeps this property blind to the repair, which is the point: enclosing a
  // root-invalid block must not read as "the block moved".
  const walk = (nodes: readonly ChildNode[], parent: PositionId | undefined): void => {
    for (const n of nodes) {
      if (n.kind === "shadow") { walk(n.children, parent); continue; }
      out.push({ id: n.id, parent }); walk(n.children, n.id);
    }
  };
  walk(t.children, undefined);
  return out;
};

// `t`'s touched id-set is read straight off its own mark ops: turnInto/indent
// build a blockType/parent op spanning EXACTLY the touched marker's own single
// position, and both types are configured non-expanding ({startBias:"before",
// endBias:"after"}) — so addMark's start AND end anchors both collapse to that
// marker's own id (see marks.ts's configFor + anchor.ts's anchorAt). A pure-splice
// edit carries no mark ops, so there is nothing to localize against — skip.
export const correctionLocality = (base: Doc, t: Transaction): void => {
  const touched = new Set<string>();
  for (const op of t.ops) {
    if (op.op !== "mark") continue;
    const ref = op.markOp.start.ref;
    if (ref !== "doc-start" && ref !== "doc-end") touched.add(idKey(ref));
  }
  if (touched.size === 0) return;

  const after = apply(base, t);
  const beforeEntries = flattenCorrected(project(base));
  const afterById = new Map(flattenCorrected(project(after)).map((e) => [idKey(e.id), e.parent]));

  for (const e of beforeEntries) {
    const chain = declaredChain(base, e.id);
    if (chain.some((c) => touched.has(idKey(c)))) continue; // in scope of the edit — may legitimately change
    const k = idKey(e.id);
    if (!afterById.has(k)) throw new Error(`correctionLocality: block ${k} vanished after a mark-only edit`);
    const afterP = afterById.get(k);
    const same = e.parent === undefined ? afterP === undefined : afterP !== undefined && idKey(e.parent) === idKey(afterP);
    if (!same) {
      throw new Error(
        `correction locality violated: block ${k}'s corrected parent moved from ` +
        `${e.parent ? idKey(e.parent) : "root"} to ${afterP ? idKey(afterP) : "root"} though its declared-parent ` +
        `chain (${chain.map(idKey).join(" -> ")}) is disjoint from the edit's touched id(s) (${[...touched].join(", ")})`,
      );
    }
  }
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
// Liveness is a stampCompare-MAX LWW register (clock first, then name) resolved at the
// applySplice layer, so the
// surviving register value — and therefore whether the revive wins — must be independent of
// which delete `rebase` happened to fold in first. This asserts BOTH rebase orders converge
// on `materialize` AND on id-uniqueness. Guards against rebaseSplice ever again dropping a
// delete/revive's register write (the "first-applied, not LWW-max" divergence).
export const reviveRegisterConvergence = (
  base: Doc, p: PositionId, delId1: PositionId, delId2: PositionId, reviveId: PositionId,
  clocks: readonly [number | undefined, number | undefined, number | undefined] = [undefined, undefined, undefined],
): void => {
  // An absent clock leaves the meta key out entirely (exactOptionalPropertyTypes), so the default
  // builds exactly the clockless transactions this property always built.
  const meta = (agent: string, clock: number | undefined) =>
    clock === undefined ? { origin: agent, agent } : { origin: agent, agent, clock };
  const t1 = tx(meta("a", clocks[0]), spliceAt(base, 0, 1, undefined, undefined, undefined, delId1));
  const t2 = tx(meta("b", clocks[1]), spliceAt(base, 0, 1, undefined, undefined, undefined, delId2));
  const t3 = tx(meta("c", clocks[2]), revive(base, [p], reviveId));
  const orderA = apply(apply(apply(base, t1), rebase(t2, t1)), t3);
  const orderB = apply(apply(apply(base, t2), rebase(t1, t2)), t3);
  if (materialize(orderA) !== materialize(orderB))
    throw new Error(`revive-register divergence:\n  A=${JSON.stringify(materialize(orderA))}\n  B=${JSON.stringify(materialize(orderB))}`);
  idUniqueness(orderA);
  idUniqueness(orderB);
};

// ── clockReachability (causal clock, Task 8) ────────────────────────────────────────────────────
// The plan's goal as a property: any peer that has seen a value can overwrite it, whatever the
// peers are called and in whatever order transactions arrive. The registers covered are text
// liveness (delete / revive), the link and bold marks (add / remove), table row and column
// liveness, and a comment thread's resolved flag. `causal` is a set of register writes
// over targets that already exist in `base` (so every delivery order is causally valid), carrying
// strictly increasing clocks in causal order, and ending with the lowest-named agent's write to
// every target at `max clock + 1`. `delivery` is the same transactions in an arbitrary order.
//
// Asserts (a) the delivered replica serializes byte-identically to the causal one, and (b) every
// probe reads its expected value on the delivered replica — the lowest-named agent's final write,
// and, where a register exposes it, that write's own stamp as the winner. Under a name-first
// comparison the lowest-named agent loses to any other agent that touched the target, so (b) is
// exactly what a clock-blind register breaks.
export interface RegisterProbe {
  readonly name: string;
  readonly read: (d: Doc) => unknown;
  readonly expected: unknown;
}

export const clockReachability = (
  base: Doc, causal: readonly Transaction[], delivery: readonly Transaction[], probes: readonly RegisterProbe[],
): void => {
  if (delivery.length !== causal.length || !causal.every((t) => delivery.includes(t)))
    throw new Error("clockReachability: delivery is not a permutation of the causal transactions");
  const fold = (order: readonly Transaction[]): Doc => order.reduce((d, t) => apply(d, t), base);
  const inCausal = fold(causal), delivered = fold(delivery);

  const high = Math.max(0, ...causal.map((t) => t.meta.clock ?? 0));
  if (highClock(delivered) !== high)
    throw new Error(`clockReachability: clocks did not arrive — highClock ${highClock(delivered)}, expected ${high}`);

  const sc = serialize(inCausal), sd = serialize(delivered);
  if (sc !== sd) throw new Error(`clock-reachability divergence:\n  causal   =${sc}\n  delivered=${sd}`);

  for (const p of probes) {
    const got = stableStringify(p.read(delivered));
    const want = stableStringify(p.expected);
    if (got !== want) throw new Error(`clock-reachability: ${p.name} reads ${got}, the lowest-named agent's final write is ${want}`);
  }
};

// Serialize round-trip, stated as a property over one doc: a deserialized copy projects to the
// same tree and re-serializes to the same bytes (so a stamp's clock survives storage).
export const serializeRoundTrip = (d: Doc): void => {
  const s = serialize(d);
  const back = deserialize(s);
  const pd = stableStringify(project(d)), pb = stableStringify(project(back));
  if (pd !== pb) throw new Error(`round-trip: project() mismatch\n  before=${pd}\n  after =${pb}`);
  const s2 = serialize(back);
  if (s2 !== s) throw new Error(`round-trip: byte fixpoint violated\n  s =${s}\n  s2=${s2}`);
};

export const invariants = (base: Doc, t1: Transaction, t2: Transaction): void => {
  // Check both rebase orders: no zero-length text run may survive recompress.
  const docs = [apply(apply(base, t1), rebase(t2, t1)), apply(apply(base, t2), rebase(t1, t2))];
  for (const d of docs)
    for (const r of d.store.runs())
      if (r.kind === "text" && r.text.length === 0) throw new Error("empty text run survived recompress");
};
