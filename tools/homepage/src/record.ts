import { arrayStore, anchorAt, serialize, deserialize, serializePositionId, type Doc, type Run, type MarkOp, type PositionId, type Anchor } from "@zettel/model";
import { glossIsland } from "@zettel/island-gloss";
import { extractInline, renderInline, type Mark, type Inline } from "./inline.ts";

// The homepage record model + its (de)serialization. A CONTENT BLOCK is a marker (its role in
// markerType, plus attrs) followed by a text run; inline marks (gloss/cite/…) are stored as
// the document's mark ops over the block's text range. The renderer's chrome template carries
// holes keyed by block index; render fills each hole with the block's re-emitted inline HTML.
//
// This is a real ADR-015 doc (arrayStore + serialize), so the butler / web client / CLI serve
// it unchanged. Ids are minted in the import/html counter space.

export const AGENT = "import/html";

// The inline mark vocabulary the renderer knows; any other mark on the doc (a comment anchor,
// say) is anchoring machinery, not homepage content, and is skipped when reading blocks back.
const INLINE_TYPES = new Set<string>(["gloss", "xrefgloss", "xref", "cite", "booklink", "link", "emkind", "em", "fnref"]);
// gloss/xrefgloss marks store an island handle as `value`, not literal text; see slipByHandle below.
const GLOSS_TYPES = new Set<string>(["gloss", "xrefgloss"]);

export interface Block {
  readonly role: string; // markerType: h1 | subtitle | dateline | abstract | para | quiet | h2 | listingcap | tablecap | footnote | ref | footer | board-h3 | board-p
  readonly attrs: Readonly<Record<string, unknown>>; // e.g. h2: { kind, sectionId, shortTitle }; ref: { refId }
  readonly inline: Inline; // plain text + marks
}

// ---- build a Doc from blocks (hand-minted ids + anchors, ADR-015 canonical) ----

export const blocksToJson = (blocks: readonly Block[]): string => {
  const runs: Run[] = [];
  const positions: PositionId[] = []; // id at each live offset (for anchor computation)
  let counter = 0;
  const id = (): PositionId => ({ agent: AGENT, counter: counter++ });
  const pending: { from: number; to: number; mark: Mark }[] = [];

  for (const b of blocks) {
    const markerId = id();
    runs.push({ kind: "marker", id: markerId, markerType: b.role, attrs: b.attrs });
    positions.push(markerId);
    const text = b.inline.text;
    if (text.length > 0) {
      const startId = id();
      for (let k = 1; k < text.length; k++) id(); // reserve per-char counters
      runs.push({ kind: "text", startId, text, attrs: {} });
      const base = positions.length;
      for (let k = 0; k < text.length; k++) positions.push({ agent: AGENT, counter: startId.counter + k });
      for (const m of b.inline.marks) pending.push({ from: base + m.from, to: base + m.to, mark: m });
    }
  }

  // gloss/xrefgloss marks carry the slip text as `mark.value`, not a rendered handle (Task 1-2:
  // gloss slips are model islands, not inline string marks). For each such pending mark, mint a
  // one-paragraph gloss island holding the slip text in its "body" slot, append it after the
  // content-block runs, and remember its handle so the mark op below stores that instead of the
  // literal text. Ids come from the same sequential counter as the content blocks above.
  const glossIslands: Run[] = [];
  const handleFor = new Map<Mark, string>();
  for (const { mark } of pending) {
    if (!GLOSS_TYPES.has(mark.type)) continue;
    const islandId = id();
    const mId = id(), tId = id();
    for (let k = 1; k < (mark.value ?? "").length; k++) id(); // reserve per-char body counters
    const body: Doc = { store: arrayStore([
      { kind: "marker", id: mId, markerType: "paragraph", attrs: {} },
      ...((mark.value ?? "").length ? [{ kind: "text", startId: tId, text: mark.value!, attrs: {} } as Run] : []),
    ]), markOps: [] };
    glossIslands.push(glossIsland(islandId, body, mark.type as "gloss" | "xrefgloss"));
    handleFor.set(mark, serializePositionId(islandId));
  }
  const allRuns = [...runs, ...glossIslands];

  const docNoMarks: Doc = { store: arrayStore(allRuns), markOps: [] };
  const anchor = (offset: number, bias: "before" | "after"): Anchor => anchorAt(docNoMarks, offset, bias);
  const markOps: MarkOp[] = pending.map(({ from, to, mark }) => {
    const value = handleFor.get(mark) ?? mark.value;
    const op: MarkOp = value === undefined
      ? { id: id(), type: mark.type, action: "add", start: anchor(from, "before"), end: anchor(to, "after") }
      : { id: id(), type: mark.type, action: "add", start: anchor(from, "before"), end: anchor(to, "after"), value };
    return op;
  });
  return serialize({ store: arrayStore(allRuns), markOps });
};

// ---- read blocks back out of a Doc ----

export interface LiveBlock extends Block { readonly marker: PositionId; readonly deleted: boolean; readonly deleter?: string }

// Walk a Doc's runs into blocks, resolving each block's mark ops back into inline Marks
// (offsets relative to the block's own text). `showDead` keeps tombstoned blocks (with the
// deleter agent) instead of skipping them.
export const jsonToBlocks = (json: string, showDead = false): LiveBlock[] => {
  const doc = deserialize(json);
  const runs = [...doc.store.runs()];
  // resolve every mark op to [start,end) live offsets + a per-run offset index
  const out: LiveBlock[] = [];
  let offset = 0;
  const runStart: { run: Run; start: number }[] = [];
  for (const r of runs) { runStart.push({ run: r, start: offset }); offset += r.kind === "text" ? r.text.length : 1; }

  // gloss/xrefgloss marks store an island HANDLE (serializePositionId(islandId)) as their
  // value, not the slip text itself (Task 1-2: gloss slips are model islands, not inline
  // string marks). Build a handle -> slip-text index from the doc's gloss island runs so the
  // render path can resolve handle -> text without inline.ts ever knowing islands exist.
  const slipByHandle = new Map<string, string>();
  for (const r of runs) {
    if (r.kind !== "island" || r.islandType !== "gloss") continue;
    const body = r.slots?.["body"];
    let text = "";
    if (body) for (const br of body.store.runs()) if (br.kind === "text" && !br.deleted) text += br.text;
    slipByHandle.set(serializePositionId(r.id), text);
  }

  const marksInRange = (from: number, to: number): Mark[] => {
    const res: Mark[] = [];
    for (const op of doc.markOps) {
      if (!INLINE_TYPES.has(op.type)) continue; // ignore non-homepage marks (e.g. a comment anchor)
      const s = resolveLive(runStart, op.start), e = resolveLive(runStart, op.end);
      if (s >= from && e <= to && e > s) {
        const isGloss = GLOSS_TYPES.has(op.type);
        const value = op.value === undefined ? undefined
          : isGloss ? (slipByHandle.get(String(op.value)) ?? String(op.value)) : String(op.value);
        res.push(value === undefined
          ? { type: op.type as Mark["type"], from: s - from, to: e - from }
          : { type: op.type as Mark["type"], from: s - from, to: e - from, value });
      }
    }
    res.sort((a, b) => a.from - b.from || b.to - a.to);
    return res;
  };

  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind !== "marker") continue;
    if (r.deleted && !showDead) continue;
    const start = runStart[i]!.start;
    // gather consecutive text runs after the marker (the store splits long runs at
    // LEAF_TARGET, so a block's text can be several runs) up to the next marker/island;
    // skip tombstoned text unless we're showing deleted content.
    let text = "";
    for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) {
      const tr = runs[j] as { text: string; deleted?: boolean };
      if (tr.deleted && !showDead) continue;
      text += tr.text;
    }
    const inline: Inline = { text, marks: text ? marksInRange(start + 1, start + 1 + text.length) : [] };
    out.push({
      role: r.markerType, attrs: r.attrs, inline,
      marker: r.id, deleted: r.deleted === true,
      ...(r.deleted ? { deleter: r.livenessId?.agent ?? "unknown" } : {}),
    });
  }
  return out;
};

// Resolve an anchor to a live offset by scanning the run-start index (small docs; O(runs)).
const resolveLive = (runStart: { run: Run; start: number }[], a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  if (a.ref === "doc-end") return runStart.reduce((n, rs) => n + (rs.run.kind === "text" ? rs.run.text.length : 1), 0);
  const ref = a.ref;
  for (const rs of runStart) {
    const r = rs.run;
    if (r.kind === "text") {
      if (r.startId.agent === ref.agent && ref.counter >= r.startId.counter && ref.counter < r.startId.counter + r.text.length) {
        const within = ref.counter - r.startId.counter;
        return a.bias === "after" ? rs.start + within + 1 : rs.start + within;
      }
    } else if (r.id.agent === ref.agent && r.id.counter === ref.counter) {
      return a.bias === "after" ? rs.start + 1 : rs.start;
    }
  }
  return 0;
};

export { extractInline, renderInline };
export type { Inline, Mark };
