import {
  isDeleted, isLiveClaim, materialize, offsetOf, pidCompare, pidEquals, resolveAmongSiblings, resolveAnchor,
  retiredSet, runLength, serializePositionId,
  type Anchor, type Doc, type MarkOp, type PositionId,
} from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { siblingsOf, type BlockReading } from "./reading.ts";

// THE READ HALF OF THE MARK VERB (docs/structured-writes.zettel, "five shapes settled").
//
// Read-before-write is a DEPENDENCY here, not an ordering preference: `mark --unset` must NAME the
// op id it retires (ADR 019 -- a key-form remove is a competitor that canonicalization can revive,
// so retirement has to be by name), and nothing can name what nothing can read. Every mark in this
// reading therefore carries its identity as a handle, in the same spelling as every other handle in
// the CLI, and those handles are what `--unset` consumes.

export type Liveness = "live" | "partially removed" | "removed";

export interface StateMark {
  readonly mark: string;
  readonly type: string;
  readonly value: unknown;
  /** LWW can leave several live claims of one type; only one is folded by readers. */
  readonly effective: boolean;
}

export interface SpanMark {
  readonly mark: string;
  readonly type: string;
  readonly value: unknown;
  /** Offsets relative to the block's own text, never document offsets. */
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export interface AnchorRow {
  readonly thread: string;
  readonly quoted: string;
  readonly liveness: Liveness;
}

export type RevisionAnchorImpact = AnchorRow;

export interface BlockMarksReading {
  readonly handle: string;
  readonly blockType: string;
  readonly state: readonly StateMark[];
  readonly spans: readonly SpanMark[];
  readonly anchors: readonly AnchorRow[];
}

// A TOTAL offset counts tombstones; `resolveAnchor` counts only live positions. Liveness is a
// statement about dead characters, so it cannot be computed in live coordinates at all -- in them,
// a deleted range and an empty range are the same number twice.
const totalOffsetOf = (doc: Doc, a: Anchor): number | null => {
  if (a.ref === "doc-start") return 0;
  let at = 0;
  if (a.ref === "doc-end") {
    for (const r of doc.store.runs()) at += runLength(r);
    return at;
  }
  for (const r of doc.store.runs()) {
    const len = runLength(r);
    if (r.kind === "text") {
      if (r.startId.agent === a.ref.agent
        && a.ref.counter >= r.startId.counter && a.ref.counter < r.startId.counter + len) {
        return at + (a.ref.counter - r.startId.counter) + (a.bias === "after" ? 1 : 0);
      }
    } else if (r.id.agent === a.ref.agent && r.id.counter === a.ref.counter) {
      return at + (a.bias === "after" ? 1 : 0);
    }
    at += len;
  }
  return null; // the anchor names a position this replica has never seen
};

// THREE VALUES, NOT A BOOLEAN. A partially removed anchor is the case a boolean has to lie about,
// and it is the interesting one: the quoted testimony is no longer wholly present, but the passage
// has not gone either. Row 40's anchor-resolution fixtures consume this field.
interface AnchorMeasure {
  readonly removed: number;
  readonly liveness: Liveness;
}

const measureAnchor = (doc: Doc, op: MarkOp): AnchorMeasure => {
  const s = totalOffsetOf(doc, op.start);
  const e = totalOffsetOf(doc, op.end);
  if (s === null || e === null || e <= s) return { removed: 0, liveness: "removed" };
  let total = 0;
  let live = 0;
  let at = 0;
  for (const r of doc.store.runs()) {
    const len = runLength(r);
    const lo = Math.max(at, s);
    const hi = Math.min(at + len, e);
    if (hi > lo) {
      total += hi - lo;
      if (r.deleted !== true) live += hi - lo;
    }
    at += len;
  }
  if (total === 0 || live === 0) return { removed: total, liveness: "removed" };
  return { removed: total - live, liveness: live === total ? "live" : "partially removed" };
};

interface ThreadAnchorState extends AnchorRow {
  readonly at: number;
  readonly removed: number;
}

const threadAnchorStates = (doc: Doc): readonly ThreadAnchorState[] => {
  const retired = retiredSet(doc.markOps);
  const threads = readThreads(doc);
  const threadHandles = new Set(threads.map((thread) => thread.handle));
  const anchorOpFor = new Map<string, MarkOp>();
  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired)) continue;
    if (typeof op.value === "string" && threadHandles.has(op.value)) anchorOpFor.set(op.value, op);
  }
  const out: ThreadAnchorState[] = [];
  for (const thread of threads) {
    const op = anchorOpFor.get(thread.handle);
    if (op === undefined) continue;
    const measured = measureAnchor(doc, op);
    out.push({
      thread: thread.handle,
      quoted: thread.anchorText,
      liveness: measured.liveness,
      at: resolveAnchor(doc, op.start),
      removed: measured.removed,
    });
  }
  return out;
};

// A revision is allowed to change commented prose. Its receipt still owes the writer the
// consequence: which threads lost live anchored positions, what they quoted before the write,
// and whether the surviving anchor is now partial or fully removed. Compare the TOMBSTONED count,
// not the live count or just the three-valued label: an equal-length replacement can add exactly
// as many live positions as it deletes, and a second edit can remove more of an already-partial
// anchor without changing that label. Either weaker comparison would lie about the current edit.
export const revisionAnchorImpacts = (before: Doc, after: Doc): readonly RevisionAnchorImpact[] => {
  const afterByThread = new Map(threadAnchorStates(after).map((anchor) => [anchor.thread, anchor]));
  const impacts: RevisionAnchorImpact[] = [];
  for (const anchor of threadAnchorStates(before)) {
    const afterAnchor = afterByThread.get(anchor.thread);
    const afterRemoved = afterAnchor?.removed ?? Number.POSITIVE_INFINITY;
    if (afterRemoved <= anchor.removed) continue;
    impacts.push({
      thread: anchor.thread,
      quoted: anchor.quoted,
      liveness: afterAnchor?.liveness ?? "removed",
    });
  }
  return impacts;
};

export const renderRevisionAnchorImpacts = (impacts: readonly RevisionAnchorImpact[]): string => {
  const count = impacts.length;
  const out = [
    `anchor impact: removed text ${count} thread${count === 1 ? "" : "s"} ${count === 1 ? "was" : "were"} anchored to`,
  ];
  for (const impact of impacts) {
    out.push(`  thread=${impact.thread} ${JSON.stringify(impact.quoted)}  ${impact.liveness}`);
  }
  return out.join("\n");
};

/** Who currently holds one mark name over one marker, by the rule `attributesAt` folds by. */
export interface MarkHolder {
  readonly mark: string;
  readonly seat: string;
  readonly value: unknown;
  /** A live key-form `remove` can win the name and suppress the type entirely. */
  readonly suppressing: boolean;
}

/**
 * The claim a reader will actually fold for `type` over `markerOffset`, or undefined when the
 * name is unheld.
 *
 * This exists for the WRITE half, not the read half: after a retire-then-add the verb has to
 * report who ended up holding the name, and an append-only record offers no compare-and-swap to
 * make that a foregone conclusion. Deliberately NOT derived from `blockMarks().state`, which
 * lists adds only — a live key-form remove can take the name and would be invisible there.
 */
export const effectiveMarkerClaim = (doc: Doc, markerOffset: number, type: string): MarkHolder | undefined => {
  const retired = retiredSet(doc.markOps);
  let winner: MarkOp | undefined;
  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired) || op.type !== type) continue;
    if (markerOffset < resolveAnchor(doc, op.start) || markerOffset >= resolveAnchor(doc, op.end)) continue;
    if (winner === undefined || pidCompare(op.id, winner.id) > 0) winner = op;
  }
  if (winner === undefined) return undefined;
  return {
    mark: serializePositionId(winner.id),
    seat: winner.id.agent,
    value: winner.value ?? true,
    suppressing: winner.action === "remove",
  };
};

/**
 * What `mark --set` says about the world AFTER its write — pure, so a test drives the claim
 * rather than the plumbing around it.
 *
 * Retire-then-add is read-then-write, and an append-only record has no compare-and-swap. If a
 * concurrent writer took this name between the read and the write, both retired a stale set and
 * the two adds tie on `pidCompare` after all — decided by agent NAME, not by who wrote last. So
 * the verb has to look again and say who holds the name, winning and losing alike. A receipt that
 * reports only your own append is true about what you wrote and silent about what is true.
 */
export const markHolderLines = (
  doc: Doc, seat: string, markerId: PositionId, name: string, wrote: unknown,
): readonly string[] => {
  const target = serializePositionId(markerId);
  // `offsetOf` returning null is NEVER SEEN, which is not the same fact as removed — so ask
  // `isDeleted` separately rather than reading one for the other.
  const at = offsetOf(doc, markerId);
  if (at === null || isDeleted(doc, markerId)) {
    return [`now holds: ${target} is no longer a live block — a concurrent write removed it.`];
  }
  const holder = effectiveMarkerClaim(doc, at, name);
  if (holder === undefined) return [`now holds: nothing — no live claim of ${name} on ${target}.`];
  const what = holder.suppressing
    ? `${name} suppressed by a remove`
    : `${name} = ${JSON.stringify(holder.value)}`;
  if (holder.seat === seat && !holder.suppressing && holder.value === wrote) {
    return [`now holds: ${what}  mark=${holder.mark} (yours)`];
  }
  return [
    `now holds: ${what}  mark=${holder.mark} by ${holder.seat} — NOT yours.`,
    "  A concurrent claim took this name between the read and the write, and a tie is decided by",
    "  agent name, not by who wrote last. Re-run to retire it by name.",
  ];
};

export const blockMarks = (doc: Doc, block: BlockReading): BlockMarksReading => {
  const retired = retiredSet(doc.markOps);
  const full = materialize(doc);
  const threadAnchors = threadAnchorStates(doc);
  const threadHandles = new Set(threadAnchors.map((anchor) => anchor.thread));

  const state: StateMark[] = [];
  const spans: SpanMark[] = [];
  // Marker-scoped claims are collected first and judged after, because "effective" is a fact
  // about IDENTITY, not about value: two live claims of one type can carry the SAME value, and
  // only one of them is the one a reader folds. Comparing values marked both effective, which
  // told `--unset` to retire either -- and retiring the loser changes nothing while reporting
  // success. Measured on the live margin record, which carries two `blockType = "list-item"`
  // claims over one marker.
  const markerClaims: MarkOp[] = [];

  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired)) continue;
    // Thread anchors are reported below through threadAnchorStates, not as ordinary spans.
    if (typeof op.value === "string" && threadHandles.has(op.value)) continue;
    const s = resolveAnchor(doc, op.start);
    const e = resolveAnchor(doc, op.end);
    // A mark covering the MARKER position is block state (checked, blockType, parent). One
    // covering only prose is a span. The marker is the state-bearing address -- which is why a
    // bare block handle is the whole address the write half needs.
    if (block.markerOffset >= s && block.markerOffset < e) {
      markerClaims.push(op);
      continue;
    }
    if (op.action !== "add") continue; // a span remove is not itself a span
    const from = Math.max(s, block.from);
    const to = Math.min(e, block.to);
    if (to <= from) continue; // nothing of this mark lies over this block
    spans.push({
      mark: serializePositionId(op.id),
      type: op.type,
      value: op.value ?? true,
      from: from - block.from,
      to: to - block.from,
      text: full.slice(from, to),
    });
  }

  // The winner per type, by the SAME rule attributesAt folds by: highest pid among live claims
  // covering this offset. A remove can win and suppress the type entirely, so removes compete
  // for the title even though only adds are listed.
  const winner = new Map<string, MarkOp>();
  for (const op of markerClaims) {
    const cur = winner.get(op.type);
    if (cur === undefined || pidCompare(op.id, cur.id) > 0) winner.set(op.type, op);
  }

  // CROSS-SIBLING RESOLUTION for `chosen` (fix round 1, Finding 1's amendment -- "Singular is
  // a property of the READING, not of the record", docs/superpowers/specs/
  // 2026-08-15-question-cards-design.md). `winner`, above, can only ever see claims that
  // target THIS block's own marker -- it has no way to know a SIBLING option also carries a
  // live `chosen` claim, which a union merge of two concurrent rulings legitimately produces
  // (each writer retired every incumbent it could see, which was none, since neither could see
  // the other's transaction). `resolveAmongSiblings` (@zettel/model) is the SAME
  // pidCompare-max fold `packages/view-dom/src/render.ts`'s card uses, fed this block's own
  // siblings (`siblingsOf`, reading.ts) -- so the card and this reading cannot disagree about
  // which option won (gate 6). Only queried when there IS more than one sibling to disagree
  // over; a lone block's ordinary per-offset fold above already covers it.
  const siblings = siblingsOf(doc, block).map((r) => ({ markerId: r.markerId, markerOffset: r.markerOffset }));
  const chosenResolution = siblings.length > 1 ? resolveAmongSiblings(doc, "chosen", siblings) : undefined;

  for (const op of markerClaims) {
    if (op.action !== "add") continue;
    const w = winner.get(op.type);
    let effective = w !== undefined && pidCompare(w.id, op.id) === 0;
    // This block's own claim IS its local winner, but LOSES the cross-sibling contest: show it
    // shadowed (reusing the existing "(shadowed)" rendering, never a second UI convention),
    // exactly as a reader already expects for any claim that isn't the one folded.
    //
    // `op.value === true` (fix round 2): `resolveAmongSiblings` only ever treats a `value ===
    // true` claim as a CANDIDATE for the sibling contest (its own `continue` on `op.value !==
    // true`) -- a `chosen=false` claim was never in that contest to begin with, so it must not
    // be shadowed by it. Without this, `chosen=false` on option1 (its true, live, effective
    // state) read `effective: false` whenever ANY sibling held a live `chosen=true` claim --
    // the card correctly left option1 undecorated while this reading called it shadowed, the
    // exact card/CLI disagreement gate 6 exists to catch.
    if (effective && op.type === "chosen" && op.value === true && chosenResolution !== undefined) {
      effective = pidEquals(chosenResolution.winner, block.markerId);
    }
    state.push({
      mark: serializePositionId(op.id),
      type: op.type,
      value: op.value ?? true,
      effective,
    });
  }

  const anchors: AnchorRow[] = [];
  for (const anchor of threadAnchors) {
    if (anchor.at < block.from || anchor.at > block.to) continue; // a collapse point AT the boundary still counts
    anchors.push({ thread: anchor.thread, quoted: anchor.quoted, liveness: anchor.liveness });
  }

  return { handle: block.handle, blockType: block.blockType, state, spans, anchors };
};

export const renderBlockMarks = (r: BlockMarksReading): string => {
  const out: string[] = [`${r.handle}  ${r.blockType}`];
  out.push(r.state.length === 0 ? "state: none" : "state:");
  for (const m of r.state) {
    out.push(`  ${m.type} = ${JSON.stringify(m.value)}  mark=${m.mark}${m.effective ? "" : "  (shadowed)"}`);
  }
  out.push(r.spans.length === 0 ? "spans: none" : "spans:");
  for (const s of r.spans) {
    out.push(`  ${s.type} [${s.from},${s.to}) ${JSON.stringify(s.text)}  mark=${s.mark}`);
  }
  out.push(r.anchors.length === 0 ? "anchors: none" : "anchors:");
  for (const a of r.anchors) {
    out.push(`  thread=${a.thread} ${JSON.stringify(a.quoted)}  ${a.liveness}`);
  }
  return out.join("\n");
};
