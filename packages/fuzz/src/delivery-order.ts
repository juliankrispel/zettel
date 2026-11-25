import { apply, applyOp, rebase, materialize, offsetOf, type Doc, type PositionId, type Transaction } from "@zettel/model";
import { project } from "@zettel/projection";

const stableStringify = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const keys = Object.keys(v as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

// The position ids a transaction DEPENDS ON existing before it can be delivered raw
// (no rebase): every splice `insert.after` (unless "doc-start"), every `deleteIds` id,
// and any path island id. Mark ops depend on nothing positional (anchors resolve
// against tombstones). This is the causal dependency set.
const deps = (t: Transaction): (PositionId | "doc-start")[] => {
  const out: (PositionId | "doc-start")[] = [];
  for (const op of t.ops) {
    if (op.op !== "island-file" && op.path?.length) out.push(op.path[0]!.islandId);
    if (op.op === "splice") {
      out.push(...op.deleteIds);
      if (op.insert && op.insert.after !== "doc-start") out.push(op.insert.after);
    } else if (op.op === "island") out.push(op.islandId);
  }
  return out;
};

const present = (doc: Doc, id: PositionId | "doc-start"): boolean =>
  id === "doc-start" || offsetOf(doc, id) !== null;

// Raw delivery: apply each transaction's ops with NO rebase, in `order`, buffering any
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
      if (deps(t).every((d) => present(acc, d))) {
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

// Rebase-delivery (the existing sequential-OT composition, duplicated locally so this
// file is self-contained): rebase each tx over every already-applied predecessor.
const rebaseDeliver = (base: Doc, order: readonly Transaction[]): Doc => {
  let acc = base;
  const applied: Transaction[] = [];
  for (const t of order) {
    let rt = t;
    for (const prev of applied) rt = rebase(rt, prev);
    acc = apply(acc, rt);
    applied.push(rt);
  }
  return acc;
};

const fingerprint = (d: Doc): string => `${materialize(d)}::${stableStringify(project(d))}`;

// Per-agent order preserved, cross-agent concurrent ops in any interleaving. For a set
// of txns each from a distinct agent (the concurrent-pair/triple families), all
// permutations are causal. Returns every causal-order-respecting delivery order.
export const causalOrders = (txns: readonly Transaction[]): Transaction[][] => {
  // group by agent, preserve within-agent order, interleave groups (all interleavings)
  const groups = new Map<string, Transaction[]>();
  for (const t of txns) { const g = groups.get(t.meta.agent) ?? []; g.push(t); groups.set(t.meta.agent, g); }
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
// itself across orders AND with rebase-delivery. Returns the first divergence (the
// counterexample) or null. NON-THROWING — the caller decides pass/fail so a RED result
// is captured, not an exception mid-fuzz.
export interface DeliveryDivergence { kind: "raw-vs-raw" | "raw-vs-rebase"; a: string; b: string; orders: string }
export const deliveryOrderFree = (base: Doc, txns: readonly Transaction[]): DeliveryDivergence | null => {
  const orders = causalOrders(txns);
  if (orders.length === 0) return null;
  const rebaseFp = fingerprint(rebaseDeliver(base, orders[0]!));
  const rawFps = orders.map((o) => fingerprint(rawDeliver(base, o)));
  const first = rawFps[0]!;
  for (let i = 1; i < rawFps.length; i++)
    if (rawFps[i] !== first) return { kind: "raw-vs-raw", a: first, b: rawFps[i]!, orders: `${orders.length}` };
  if (first !== rebaseFp) return { kind: "raw-vs-rebase", a: first, b: rebaseFp, orders: `${orders.length}` };
  return null;
};
