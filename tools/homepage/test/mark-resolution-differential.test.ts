import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  serialize, attributesAt, serializePositionId, addMark, marker, text, doc as buildDoc, type Doc,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { jsonToBlocks, type Mark } from "../src/record.ts";

// Task 3.1 (Project C, Landing 3) — a FINDING-SURFACER, not a pass/fail gate.
//
// The homepage's LIVE publish path (record.ts's marksInRange) resolves overlapping inline
// mark ops by SEQ-LWW: among ops sharing an exact resolved (type,s,e), the one that appears
// LAST in doc.markOps' append order wins. The model's own conflict rule (marks.ts's
// attributesAt) is different: among ALL ops of a type covering an offset, the one with the
// max pidCompare(id) wins (agent-name lexicographic, then counter — NOT chronological). Task
// 3.2 (conditional, NOT this task) would switch record.ts to the model rule; whether that is
// safe depends entirely on whether the two rules ever disagree over the REAL record. This
// test computes that differential over site/homepage.zettel and PRINTS the verdict — it must
// never itself assert "agree" (a false agree here would let 3.2 silently break the golden),
// and disagreement is an expected, useful finding, not a test failure.

registerCommentIsland();
registerGlossIsland(); // the record has islands (comment threads + gloss slips) — register before loadDoc

const HERE = dirname(fileURLToPath(import.meta.url));
const root = join(HERE, "..", "..", "..");
const dir = join(root, "site", "homepage.zettel");

const readAllTxns = (d: string): TxnFile[] => {
  const txnsDir = join(d, "txns");
  const out: TxnFile[] = [];
  const walk = (dd: string, prefix: string): void => {
    let entries;
    try { entries = readdirSync(dd, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dd, e.name), rel);
      else if (e.name.endsWith(".json")) out.push({ name: rel, json: readFileSync(join(dd, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return out;
};

// The homepage's inline mark vocabulary (mirrors record.ts's private INLINE_TYPES/GLOSS_TYPES —
// kept read-only here; this differential must not touch record.ts).
const INLINE_TYPES: readonly string[] = ["gloss", "xrefgloss", "xref", "cite", "booklink", "link", "emkind", "em", "fnref"];
const GLOSS_TYPES = new Set<string>(["gloss", "xrefgloss"]);

// ---- block geometry in the model's LIVE offset space (mirrors newsprint.test.ts's blockOf,
// generalized to every block, plus an intra-block-tombstone check) ----

interface BlockGeometry {
  readonly marker: string; // serialized PositionId — the join key with jsonToBlocks' LiveBlock[]
  readonly liveStart: number; // the marker's own live offset
  readonly liveTextLen: number; // length of the block's LIVE text (tombstoned text runs excluded)
  readonly hasIntraTombstone: boolean; // a deleted run sits inside this block's own marker+text group
}

const blockGeometries = (doc: Doc): BlockGeometry[] => {
  const runs = [...doc.store.runs()];
  const out: BlockGeometry[] = [];
  let liveOff = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.deleted) continue; // dead runs never occupy live offset space and never open a live block
    if (r.kind === "marker") {
      const liveStart = liveOff;
      let liveTextLen = 0;
      let hasIntraTombstone = false;
      for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) {
        const tr = runs[j] as { text: string; deleted?: boolean };
        if (tr.deleted) { hasIntraTombstone = true; continue; }
        liveTextLen += tr.text.length;
      }
      out.push({ marker: serializePositionId(r.id), liveStart, liveTextLen, hasIntraTombstone });
    }
    liveOff += r.kind === "text" ? r.text.length : 1;
  }
  return out;
};

// gloss/xrefgloss marks store an island HANDLE as their raw value; marksInRange resolves it to
// slip text via a handle->text index built off the doc's gloss islands (record.ts:104-111). Build
// the same index here so both sides' gloss values are comparable (facts.md's normalization step).
const buildSlipByHandle = (doc: Doc): Map<string, string> => {
  const map = new Map<string, string>();
  for (const r of doc.store.runs()) {
    if (r.kind !== "island" || r.islandType !== "gloss") continue;
    const body = r.slots["body"];
    let text = "";
    if (body) for (const br of body.store.runs()) if (br.kind === "text" && !br.deleted) text += br.text;
    map.set(serializePositionId(r.id), text);
  }
  return map;
};

// The id-order (attributesAt) equivalent of marksInRange's Mark[] for one block: sample
// attributesAt at every LIVE text offset in the block, keep only INLINE_TYPES, resolve gloss
// handles the same way marksInRange does, and coalesce consecutive equal (type,value) runs into
// block-local ranges — independently per type (types can overlap, same as marksInRange's output).
const idMarksForBlock = (doc: Doc, geo: BlockGeometry, slipByHandle: Map<string, string>): Mark[] => {
  const marks: Mark[] = [];
  const textStart = geo.liveStart + 1;
  for (const type of INLINE_TYPES) {
    let curActive = false;
    let curValue: string | undefined;
    let curFrom = 0;
    const flush = (to: number): void => {
      if (!curActive) return;
      marks.push(curValue === undefined
        ? { type: type as Mark["type"], from: curFrom, to }
        : { type: type as Mark["type"], from: curFrom, to, value: curValue });
    };
    for (let k = 0; k <= geo.liveTextLen; k++) {
      let active = false;
      let value: string | undefined;
      if (k < geo.liveTextLen) {
        const attrs = attributesAt(doc, textStart + k);
        const raw = attrs[type];
        if (raw !== undefined) {
          active = true;
          if (raw !== true) value = GLOSS_TYPES.has(type) ? (slipByHandle.get(String(raw)) ?? String(raw)) : String(raw);
        }
      }
      if (active !== curActive || value !== curValue) { flush(k); curActive = active; curValue = value; curFrom = k; }
    }
  }
  marks.sort((a, b) => a.from - b.from || b.to - a.to);
  return marks;
};

// ---- the differential itself ----

interface Disagreement {
  readonly blockIndex: number;
  readonly type: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly seqLWWReading: string;
  readonly attributesAtReading: string;
}

interface DifferentialResult {
  readonly blockCount: number;
  readonly markCount: number; // total seq-LWW inline marks across the record (the "AGREE" line's M)
  readonly disagreements: readonly Disagreement[];
  readonly tombstoneBlocks: readonly number[]; // block indices flagged offset-space-skewed
}

const markKey = (type: string, from: number, to: number): string => `${type}#${from}#${to}`;

// A tagged reading, NOT a string: a plain `m.value === undefined ? "present" : m.value` sentinel
// would collide with a real mark whose value is literally the string "present" (or "absent"),
// making two genuinely different readings compare equal. The `present` flag and the `value`
// field are orthogonal here — no real value can masquerade as the no-value case.
type Reading = { readonly present: false } | { readonly present: true; readonly value?: string };
const readingOf = (m: Mark | undefined): Reading =>
  m === undefined ? { present: false } : m.value === undefined ? { present: true } : { present: true, value: m.value };
const readingEqual = (a: Reading, b: Reading): boolean => a.present === b.present && (!a.present || a.value === b.value);
const formatReading = (r: Reading): string => (!r.present ? "absent" : r.value === undefined ? "present" : r.value);

// diffDoc: the per-doc mark-resolution comparison, extracted as a reusable pure function so it
// is callable on ANY doc — not just site/homepage.zettel. The real-record test below still
// calls it exactly as computeDifferential used to be called (pure rename, zero behavior change);
// the positive-control test further down calls it on a hand-built SYNTHETIC doc to prove the
// comparison can actually detect a disagreement (Fix 1).
const diffDoc = (doc: Doc): DifferentialResult => {
  const blocks = jsonToBlocks(serialize(doc)); // the seq-LWW reading — free, IS the current publish path
  const geoByMarker = new Map<string, BlockGeometry>();
  for (const g of blockGeometries(doc)) geoByMarker.set(g.marker, g);
  const slipByHandle = buildSlipByHandle(doc);

  const disagreements: Disagreement[] = [];
  const tombstoneBlocks: number[] = [];
  let markCount = 0;

  blocks.forEach((block, blockIndex) => {
    markCount += block.inline.marks.length;
    const markerKey = serializePositionId(block.marker);
    const geo = geoByMarker.get(markerKey);
    if (!geo) throw new Error(`differential: no live geometry found for block ${blockIndex} (marker ${markerKey})`);

    if (geo.hasIntraTombstone) {
      // CONSERVATIVE: marksInRange's block-local offsets count tombstone widths; attributesAt's
      // are live-only. With an intra-block tombstone the two block-local spaces do NOT coincide,
      // so index-wise comparison here would be unsound. Per facts.md: surface as a POTENTIAL
      // disagreement rather than silently agreeing.
      tombstoneBlocks.push(blockIndex);
      disagreements.push({
        blockIndex, type: "(offset-space-skew)", from: 0, to: block.inline.text.length, text: block.inline.text,
        seqLWWReading: "NOT COMPARED — intra-block tombstone skews block-local offsets",
        attributesAtReading: "NOT COMPARED — intra-block tombstone skews block-local offsets",
      });
      return;
    }

    const idMarks = idMarksForBlock(doc, geo, slipByHandle);
    const seqByKey = new Map<string, Mark>();
    for (const m of block.inline.marks) seqByKey.set(markKey(m.type, m.from, m.to), m);
    const idByKey = new Map<string, Mark>();
    for (const m of idMarks) idByKey.set(markKey(m.type, m.from, m.to), m);

    const allKeys = [...new Set([...seqByKey.keys(), ...idByKey.keys()])].sort((a, b) => {
      const af = Number(a.split("#")[1]), bf = Number(b.split("#")[1]);
      const at = Number(a.split("#")[2]), bt = Number(b.split("#")[2]);
      return af - bf || at - bt || (a < b ? -1 : a > b ? 1 : 0);
    });

    for (const key of allKeys) {
      const seqReading = readingOf(seqByKey.get(key));
      const idReading = readingOf(idByKey.get(key));
      if (readingEqual(seqReading, idReading)) continue;
      const [type, fromS, toS] = key.split("#") as [string, string, string];
      const from = Number(fromS), to = Number(toS);
      disagreements.push({ blockIndex, type, from, to, text: block.inline.text.slice(from, to), seqLWWReading: formatReading(seqReading), attributesAtReading: formatReading(idReading) });
    }
  });

  disagreements.sort((a, b) => a.blockIndex - b.blockIndex || a.type.localeCompare(b.type) || a.from - b.from || a.to - b.to);
  return { blockCount: blocks.length, markCount, disagreements, tombstoneBlocks };
};

const formatReport = (result: DifferentialResult): string => {
  if (result.disagreements.length === 0) return `AGREE over the whole record (blocks=${result.blockCount}, inline marks=${result.markCount})`;
  const lines = result.disagreements.map((d) =>
    `  blockIndex=${d.blockIndex} type=${d.type} from=${d.from} to=${d.to} text=${JSON.stringify(d.text)} seqLWWReading=${JSON.stringify(d.seqLWWReading)} attributesAtReading=${JSON.stringify(d.attributesAtReading)}`);
  return [`DISAGREE: ${result.disagreements.length} disagreement(s) over the record (blocks=${result.blockCount}, inline marks=${result.markCount})`, ...lines].join("\n");
};

// ---- load once, run the differential TWICE (determinism evidence), print the verbatim report ----

const doc = loadDoc(readFileSync(join(dir, "base.json"), "utf8"), readAllTxns(dir));
const resultA = diffDoc(doc);
const resultB = diffDoc(doc);
const reportA = formatReport(resultA);
const reportB = formatReport(resultB);
const tombstoneLine = resultA.tombstoneBlocks.length === 0
  ? `intra-block tombstones: NONE found across ${resultA.blockCount} live blocks — marksInRange's tombstone-counting block-local offsets and attributesAt's live-only block-local offsets coincide.`
  : `intra-block tombstones: found in ${resultA.tombstoneBlocks.length} block(s) [${resultA.tombstoneBlocks.join(", ")}] — flagged offset-space-skewed, reported as potential disagreements rather than compared index-wise.`;

console.log("\n--- mark-resolution differential: homepage seq-LWW (marksInRange) vs model attributesAt ---");
console.log(tombstoneLine);
console.log(reportA);
console.log("--- end differential ---\n");

// FINDING-SURFACER, not a gate: the assertions below hold regardless of whether the two
// resolvers agree or disagree over the record. This test must NEVER assert "agree" and must
// NEVER fail because a disagreement was found — the disagreement list above (if any) is the
// deliverable that drives Julian's Landing-3 decision, not a defect this test reports.

test("mark-resolution differential: the record loads and the differential runs to completion", () => {
  assert.ok(resultA.blockCount > 0, "site/homepage.zettel loaded at least one live block");
  assert.ok(Array.isArray(resultA.disagreements), "the differential produced a disagreement list (possibly empty)");
});

test("mark-resolution differential: output is deterministic across two independent runs", () => {
  assert.equal(reportB, reportA, "computing the differential twice over the same loaded doc yields byte-identical output");
});

test("mark-resolution differential: the intra-block-tombstone check ran and was logged", () => {
  assert.equal(typeof tombstoneLine, "string");
  assert.ok(tombstoneLine.length > 0);
  assert.ok(Array.isArray(resultA.tombstoneBlocks));
});

// ---- positive control (Fix 1): prove diffDoc can actually DETECT a disagreement ----
//
// Nothing above ever exercises the "disagree" branch — site/homepage.zettel happens to AGREE,
// so if a future edit silently disabled the comparison (e.g. made readingOf always return the
// same thing, or made allKeys always empty), every test above would stay green and the
// differential would print AGREE vacuously. This test builds a SYNTHETIC doc engineered to
// diverge and asserts diffDoc finds it — a real assertion test on synthetic data, not the
// finding-surfacer above (which never asserts agree/disagree over the real record).
//
// IMPORTANT NUANCE: serialize() canonicalizes markOps by pidCompare (serialize.ts:24) before
// the seq-LWW side ever sees them (diffDoc calls jsonToBlocks(serialize(doc))). So for two ops
// sharing the SAME exact resolved (type,s,e) range, "last in canonical order" and "max
// pidCompare(id)" are the SAME op — seq-LWW and attributesAt provably AGREE on same-range
// conflicts once serialized, and a same-range add/add or add/remove pair is NOT a valid
// positive control (it would, correctly, show AGREE and prove nothing about detection; don't
// "fix" this test by switching to a same-range conflict).
//
// The two rules diverge only on scenario (b): two same-type marks over DIFFERENT overlapping
// ranges. marksInRange's winners map is keyed by the exact (type,s,e) triple, so BOTH ops
// survive as distinct marks in the seq-LWW reading. attributesAt instead re-decides a winner
// independently at EVERY offset and coalesces the result into a differently-shaped set of
// ranges — a genuine divergence. Build exactly that: one "em" mark over doc-live-offsets [1,7)
// (block-local [0,6), the text "abcdef") minted by agent "a", and a second "em" mark over
// doc-live-offsets [4,10) (block-local [3,9), the text "defghi") minted by agent "z" — "z"
// pidCompare-dominates "a", so attributesAt's per-offset winner is markB wherever both cover,
// but since neither mark carries an explicit value (both are boolean-style), attributesAt's
// output collapses the whole union into ONE span (block-local [0,9)) — a shape neither of the
// two seq-LWW marks matches.
test("mark-resolution differential: diffDoc DETECTS a disagreement on a synthetic scenario-(b) doc", () => {
  const base = buildDoc(marker({ agent: "s", counter: 0 }, "para"), text({ agent: "s", counter: 1 }, "abcdefghij"));
  const markA = addMark(base, 1, 7, "em", { agent: "a", counter: 0 }).markOp; // block-local [0,6)
  const markB = addMark(base, 4, 10, "em", { agent: "z", counter: 0 }).markOp; // block-local [3,9), "z" > "a"
  const synthetic: Doc = { store: base.store, markOps: [markA, markB], unplaced: base.unplaced };

  const result = diffDoc(synthetic);
  assert.ok(result.disagreements.length > 0, "the two-different-overlapping-ranges scenario produces at least one disagreement");

  const expected = [
    { blockIndex: 0, type: "em", from: 0, to: 6, text: "abcdef", seqLWWReading: "present", attributesAtReading: "absent" },
    { blockIndex: 0, type: "em", from: 0, to: 9, text: "abcdefghi", seqLWWReading: "absent", attributesAtReading: "present" },
    { blockIndex: 0, type: "em", from: 3, to: 9, text: "defghi", seqLWWReading: "present", attributesAtReading: "absent" },
  ];
  assert.deepEqual(result.disagreements, expected, "seq-LWW keeps both marks as distinct ranges ([0,6) and [3,9)); attributesAt collapses them into one span ([0,9)) since neither carries a value — the three range-shape mismatches are the detected disagreement");
});
