import { applyOp, docAtPath, materialize, offsetOf, type Doc, type Op, type PositionId, type Transaction } from "@zettel/model";
import { project } from "@zettel/projection";

const stableStringify = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const keys = Object.keys(v as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

// The position ids a transaction DEPENDS ON existing before it can be delivered raw:
// every splice `insert.after` ("doc-start" is always present), every `deleteIds` and
// `reviveIds` id, and any path island id. Mark ops depend on nothing positional (anchors
// resolve against tombstones). This is the causal dependency set.
export const deps = (t: Transaction): (PositionId | "doc-start")[] =>
  t.ops.flatMap((op) => [...(op.path?.length ? [op.path[0]!.islandId] : []), ...opDeps(op)]);

// The ids one op names inside the document its path leads to.
const opDeps = (op: Op): (PositionId | "doc-start")[] =>
  op.op === "splice" ? [...op.deleteIds, ...(op.reviveIds ?? []), ...(op.insert ? [op.insert.after] : [])]
    : op.op === "island" ? [op.islandId] : [];

const present = (doc: Doc, id: PositionId | "doc-start"): boolean =>
  id === "doc-start" || offsetOf(doc, id) !== null;

// Each island on an op's path is present one level up, and the op's own ids in the slot it leads to.
const ready = (doc: Doc, op: Op): boolean => {
  const path = op.path ?? [];
  return path.every((step, i) => present(docAtPath(doc, path.slice(0, i)), step.islandId))
    && opDeps(op).every((id) => present(docAtPath(doc, path), id));
};

// Raw delivery: apply each transaction's ops as written, in `order`, buffering any
// transaction whose deps aren't yet present, looping to a fixpoint (Yjs-style
// buffer-until-integrable). Throws only if a dep is never satisfiable (a non-causal order).
export const rawDeliver = (base: Doc, order: readonly Transaction[]): Doc => {
  let acc = base;
  const pending = [...order];
  let progress = true;
  while (pending.length && progress) {
    progress = false;
    for (let i = 0; i < pending.length; ) {
      const t = pending[i]!;
      if (t.ops.every((op) => ready(acc, op))) {
        // Explicit lambda, not a bare `applyOp` reference: `reduce` calls its callback with
        // (acc, value, index, array), and applyOp's optional third param would otherwise
        // receive the op's index as `onSkip` (see the note in @zettel/model's `apply`).
        // GATED BY TYPECHECK: reverting this line to bare `t.ops.reduce(applyOp, acc)` fails
        // `pnpm typecheck` (TS2322 + TS2769 on this line) — confirmed by reverting and running
        // typecheck (2026-07-31, task 1 fix round). No fuzz run here currently drives a skipped
        // op through this fold, so it is typecheck, not a red test, that guards this site.
        // The transaction's clock is forwarded, as `apply` does: without it every op would resolve
        // its registers at clock 0 and raw delivery would decide races by name alone.
        acc = t.ops.reduce((d, op) => applyOp(d, op, undefined, t.meta.clock), acc);
        pending.splice(i, 1);
        progress = true;
      } else i++;
    }
  }
  if (pending.length) throw new Error("rawDeliver: non-causal order (deps never satisfied)");
  return acc;
};

const fingerprint = (d: Doc): string => `${materialize(d)}::${stableStringify(project(d))}`;

// Per-peer order preserved, cross-peer concurrent ops in any interleaving. For a set
// of txns each from a distinct peer (the concurrent-pair/triple families), all
// permutations are causal. Returns every causal-order-respecting delivery order.
export const causalOrders = (txns: readonly Transaction[]): Transaction[][] => {
  // group by peer, preserve within-peer order, interleave groups (all interleavings)
  const groups = new Map<string, Transaction[]>();
  for (const t of txns) { const g = groups.get(t.meta.peer) ?? []; g.push(t); groups.set(t.meta.peer, g); }
  const lists = [...groups.values()];
  const out: Transaction[][] = [];
  const weave = (acc: Transaction[], rest: Transaction[][]): void => {
    if (rest.every((r) => r.length === 0)) { out.push(acc); return; }
    rest.forEach((r, i) => {
      if (r.length === 0) return;
      const [head, ...tail] = r;
      const next = rest.map((x, j) => (j === i ? tail : x));
      weave([...acc, head!], next);
    });
  };
  weave([], lists);
  return out;
};

// THE EXPERIMENT: over every causal-order-respecting delivery, raw delivery agrees with
// itself across orders. Returns the first divergence (the counterexample) or null.
// NON-THROWING — the caller decides pass/fail so a RED result is captured, not an exception
// mid-fuzz.
export interface DeliveryDivergence { kind: "raw-vs-raw"; a: string; b: string; orders: string }
export const deliveryOrderFree = (base: Doc, txns: readonly Transaction[]): DeliveryDivergence | null => {
  const orders = causalOrders(txns);
  const rawFps = orders.map((o) => fingerprint(rawDeliver(base, o)));
  const first = rawFps[0];
  for (let i = 1; i < rawFps.length; i++)
    if (rawFps[i] !== first) return { kind: "raw-vs-raw", a: first!, b: rawFps[i]!, orders: `${orders.length}` };
  return null;
};
