import {
  isLiveClaim, materialize, pidCompare, resolveAnchor, retiredSet, runLength,
  serializePositionId,
  type Anchor, type Doc, type MarkOp,
} from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import type { BlockReading } from "./reading.ts";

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
const livenessOf = (doc: Doc, op: MarkOp): Liveness => {
  const s = totalOffsetOf(doc, op.start);
  const e = totalOffsetOf(doc, op.end);
  if (s === null || e === null || e <= s) return "removed";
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
  if (total === 0 || live === 0) return "removed";
  return live === total ? "live" : "partially removed";
};

export const blockMarks = (doc: Doc, block: BlockReading): BlockMarksReading => {
  const retired = retiredSet(doc.markOps);
  const full = materialize(doc);

  // A thread's anchor mark carries the thread's handle as its VALUE (marginalia's readThreads
  // keys on exactly that). Matching against the live thread handles avoids importing the mark
  // type's name and cannot collide with a link href, which is never a handle.
  const threads = readThreads(doc);
  const threadHandles = new Set(threads.map((t) => t.handle));
  const anchorOpFor = new Map<string, MarkOp>();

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
    if (typeof op.value === "string" && threadHandles.has(op.value)) {
      anchorOpFor.set(op.value, op);
      continue; // an anchor is reported as an anchor, not as a span over the prose it covers
    }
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
  for (const op of markerClaims) {
    if (op.action !== "add") continue;
    const w = winner.get(op.type);
    state.push({
      mark: serializePositionId(op.id),
      type: op.type,
      value: op.value ?? true,
      effective: w !== undefined && pidCompare(w.id, op.id) === 0,
    });
  }

  const anchors: AnchorRow[] = [];
  for (const t of threads) {
    const op = anchorOpFor.get(t.handle);
    if (op === undefined) continue;               // retracted: the anchor mark was removed by name
    const at = resolveAnchor(doc, op.start);
    if (at < block.from || at > block.to) continue; // a collapse point AT the boundary still counts
    anchors.push({ thread: t.handle, quoted: t.anchorText, liveness: livenessOf(doc, op) });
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
