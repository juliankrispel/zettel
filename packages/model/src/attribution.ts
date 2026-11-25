import { resolveAnchor } from "./anchor.js";
import { type Doc } from "./doc.js";
import { stampCompare, type AgentId, type PositionId } from "./ids.js";
import { retiredSet, isLiveClaim, type MarkOp } from "./marks.js";

// The address IS the byline: a PositionId's agent is its author, a field read
// that cannot drift (renaming is forbidden). Works on a tombstoned id — the id
// carries its author regardless of liveness. For a live offset, compose
// authorOf(positionIdAt(doc, offset)).
export const authorOf = (id: PositionId): AgentId => id.agent;

// The authorship map of a live-space range [from, to): one segment per MAXIMAL
// contiguous same-agent span. RLE run boundaries ARE authorship boundaries (a
// text run's chars share one startId.agent), so this is exact and O(runs).
export const authorship = (doc: Doc, from: number, to: number): readonly { from: number; to: number; agent: AgentId }[] => {
  const out: { from: number; to: number; agent: AgentId }[] = [];
  let off = 0;
  for (const r of doc.store.runs()) {
    if (r.deleted === true) continue; // live space
    const len = r.kind === "text" ? r.text.length : 1;
    const agent = r.kind === "text" ? r.startId.agent : r.id.agent;
    const runFrom = off;
    off += len;
    const segFrom = Math.max(runFrom, from);
    const segTo = Math.min(off, to);
    if (segFrom >= segTo) continue;
    const last = out[out.length - 1];
    if (last !== undefined && last.agent === agent && last.to === segFrom) last.to = segTo; // coalesce adjacent same-agent
    else out.push({ from: segFrom, to: segTo, agent });
  }
  return out;
};

// THE per-offset LWW fold itself (half-open [s,e), winner by pidCompare(op.id) — agent then
// counter — ADR 012: under a lost tie the stampCompare-max wins), exposed as the OP rather than
// a derived field, so a caller that needs the id (not just the value or the author) has one
// place to get it. `attributesAt` and `markAuthorOf` are both this fold, read differently
// (attributesAt projects EVERY type's value at once; markAuthorOf projects one type's author);
// this is the fold's third, most literal reading, and the one a caller doing pidCompare work
// of its own (e.g. `resolveAmongSiblings`, below) needs.
export const markOpAt = (doc: Doc, offset: number, markType: string): MarkOp | undefined => {
  const retired = retiredSet(doc.markOps);
  let winner: MarkOp | undefined;
  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired)) continue;
    if (op.type !== markType) continue;
    const s = resolveAnchor(doc, op.start);
    const e = resolveAnchor(doc, op.end);
    if (offset < s || offset >= e) continue;
    if (winner === undefined || stampCompare(op.id, winner.id) > 0) winner = op;
  }
  return winner;
};

// Who applied the winning mark of `markType` at `offset` (who bolded != who
// wrote). The IDENTICAL LWW fold as attributesAt (half-open [s,e), winner by
// pidCompare(op.id) — agent then counter), returning the surviving op's author
// iff it's an active `add` (ADR 012: under a lost tie the stampCompare-max wins).
// "Identical" includes ADR 019's retirement clause: a retired claim has no
// author to credit, and a retirement is not itself a claim. This is the FIFTH
// reader — ADR 019's compatibility section names four, and missing this one
// would have kept crediting an author for a claim that is no longer live.
export const markAuthorOf = (doc: Doc, offset: number, markType: string): AgentId | undefined => {
  const winner = markOpAt(doc, offset, markType);
  return winner !== undefined && winner.action === "add" ? winner.id.agent : undefined;
};

/**
 * SINGULAR IS A PROPERTY OF THE READING, NOT OF THE RECORD (docs/superpowers/specs/
 * 2026-08-15-question-cards-design.md). Retire-then-add (ADR 019) resolves competition over
 * ONE span, because a retirement names an op id. Uniqueness across a SET of spans is NOT a
 * register property: two seats on two replicas can each retire every incumbent THEY can see
 * (none) and add their own claim over a DIFFERENT span, and a union merge legitimately
 * delivers both, live, at different offsets — neither writer did anything wrong, and no
 * write-time change can prevent it.
 *
 * So this resolves it at READ time, the same fold the model already uses one level up: each
 * candidate's own LOCAL winner is found first (`markOpAt`, the ordinary per-offset LWW fold),
 * then the SET's winner is the `stampCompare`-max across those candidates' own winning ops.
 * Deterministic and convergent — every replica that has integrated the same transactions
 * computes the same answer, independent of arrival order.
 *
 * `contested` is true when MORE than one candidate carries a live, active claim — the
 * concurrent-ruling case a reading must show honestly (name the resolved winner, but say two
 * hands ruled) rather than silently pick one and hide the other.
 *
 * Callers supply their OWN candidate list (each surface already has its own way to enumerate
 * "the sibling options of this question" — `packages/view-dom`'s projected tree, the CLI's
 * two-hop `BlockReading.parent` chain): this function does no tree-walking of its own, so it
 * carries no dependency beyond `@zettel/model`, and both surfaces reading it is what makes gate
 * 6 (card/CLI parity) a property of ONE fold rather than two hand-synced derivations.
 */
export interface SiblingChoice { readonly markerId: PositionId; readonly markerOffset: number }
export interface ResolvedChoice {
  /** The candidate whose claim wins — the ONE the reading may show as chosen. */
  readonly winner: PositionId;
  /** More than one candidate carried a live, active claim: two hands ruled concurrently. */
  readonly contested: boolean;
}
export const resolveAmongSiblings = (
  doc: Doc, markType: string, candidates: readonly SiblingChoice[],
): ResolvedChoice | undefined => {
  let winner: { markerId: PositionId; op: MarkOp } | undefined;
  let liveCount = 0;
  for (const c of candidates) {
    const op = markOpAt(doc, c.markerOffset, markType);
    if (op === undefined || op.action !== "add" || op.value !== true) continue;
    liveCount++;
    if (winner === undefined || stampCompare(op.id, winner.op.id) > 0) winner = { markerId: c.markerId, op };
  }
  return winner === undefined ? undefined : { winner: winner.markerId, contested: liveCount > 1 };
};

/**
 * Every LIVE claim of `markType` whose resolved span covers ANY offset in `offsets` — the
 * WRITE-side mirror of `resolveAmongSiblings`'s reading fold. `resolveAmongSiblings` picks the
 * single stampCompare-max winner across candidates; a caller doing ADR 019's retire-then-add needs
 * every CURRENT incumbent instead, so nothing is left live to win once today's winner is retired.
 * (Single-offset callers pass a one-element `offsets`.)
 *
 * This is the sanctioned whole-record door itself — `packages/model` is not a fenced layer — for
 * exactly the fold `scripts/whole-record-fence.test.ts` asks a keypress-reachable caller (e.g.
 * `packages/marginalia`) to push down here rather than re-scan `doc.markOps` in place.
 */
export const liveClaimsCovering = (
  doc: Doc, markType: string, offsets: Iterable<number>,
): readonly MarkOp[] => {
  const offsetList = [...offsets];
  const retired = retiredSet(doc.markOps);
  const out: MarkOp[] = [];
  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired) || op.type !== markType) continue;
    const s = resolveAnchor(doc, op.start);
    const e = resolveAnchor(doc, op.end);
    if (offsetList.some((o) => s <= o && o < e)) out.push(op);
  }
  return out;
};

// Every position `agent` ADDED (inserted) with counter >= watermark, in doc
// order, FULL space (a tombstoned position was still added). Counters are the
// unified Lamport clock — sparse per agent — so filter by the ACTUAL ids, never
// an assumed-dense [watermark, max] range.
export const addedSince = (doc: Doc, agent: AgentId, watermark: number): readonly PositionId[] => {
  const out: PositionId[] = [];
  for (const r of doc.store.runs()) {
    if (r.kind === "text") {
      for (let i = 0; i < r.text.length; i++) {
        const counter = r.startId.counter + i;
        if (r.startId.agent === agent && counter >= watermark) out.push({ agent, counter });
      }
    } else if (r.id.agent === agent && r.id.counter >= watermark) {
      out.push({ agent: r.id.agent, counter: r.id.counter });
    }
  }
  return out;
};

// Who tombstoned `id`, off the liveness register (ADR 006): the run owning `id`,
// if deleted, reports its livenessId.agent (the op that flipped its liveness).
// undefined for a live position, a never-deleted atom (no livenessId), or a
// foreign id.
export const deleterOf = (doc: Doc, id: PositionId): AgentId | undefined => {
  for (const r of doc.store.runs()) {
    const owns = r.kind === "text"
      ? r.startId.agent === id.agent && id.counter >= r.startId.counter && id.counter < r.startId.counter + r.text.length
      : r.id.agent === id.agent && r.id.counter === id.counter;
    if (!owns) continue;
    return r.deleted === true && r.livenessId !== undefined ? r.livenessId.agent : undefined;
  }
  return undefined; // foreign id
};
