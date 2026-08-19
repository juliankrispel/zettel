import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { serialize, attributesAt, serializePositionId, marker, text, addMark, doc as buildDoc, type Doc } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { jsonToBlocks, type Mark } from "../src/record.ts";

// Task 4.1 — the projection regression gate.
//
// golden.test.ts round-trips extract(index.html) -> record -> render and checks byte-identity;
// both sides of that round-trip go through the SAME projection (jsonToBlocks/renderInline), so it
// can NEVER see a record -> render offset defect (a bug in jsonToBlocks would shift both sides the
// same way and still compare equal). This test instead checks the projection AGAINST the model's
// own ground truth (marks.ts's attributesAt) directly on the COMMITTED record — the record has
// real tombstones (an editorial edit already happened inside a block), which is exactly the
// condition the golden fixture (no tombstones) can't exercise. This is the class of defect
// war-stories.md's "Revision 43" entry names (full-space vs. live-space confusion) — the 4th
// recorded strike, this time in the mark offset index rather than the block text.
//
// Soundness + no-drop completeness, NOT set-equality: marksInRange (record.ts) and attributesAt
// (marks.ts) legitimately differ in GRANULARITY — marksInRange keeps overlapping same-type marks
// with different ranges as distinct Mark objects; attributesAt re-decides a winner independently
// at every offset and coalesces the result (docs/mark-lww-atemporality-finding.md). Comparing the
// two Mark[] arrays for set-equality would fail on a legitimate future case (two overlapping
// same-type marks over different ranges — see mark-resolution-differential.test.ts's positive
// control). Soundness ("what marksInRange reports is never wrong") and no-drop completeness
// ("nothing attributesAt attests is missing") hold regardless of that granularity difference.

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

// mirrors record.ts's private INLINE_TYPES/GLOSS_TYPES — kept read-only here; this gate must
// never import record.ts's internals, only its public jsonToBlocks.
const INLINE_TYPES: readonly string[] = ["gloss", "xrefgloss", "xref", "cite", "booklink", "link", "emkind", "em", "fnref"];
const GLOSS_TYPES = new Set<string>(["gloss", "xrefgloss"]);

interface BlockGeometry { readonly marker: string; readonly liveStart: number }

// The marker's own LIVE offset for every live block — the join key back to jsonToBlocks'
// block-local (0-based) mark ranges. A block-local offset k corresponds to doc-live offset
// `liveStart + 1 + k` (the `+1` skips the marker itself, which occupies one live position).
const blockGeometries = (doc: Doc): BlockGeometry[] => {
  const runs = [...doc.store.runs()];
  const out: BlockGeometry[] = [];
  let liveOff = 0;
  for (const r of runs) {
    if (r.deleted) continue; // dead runs never occupy live offset space
    if (r.kind === "marker") out.push({ marker: serializePositionId(r.id), liveStart: liveOff });
    liveOff += r.kind === "text" ? r.text.length : 1;
  }
  return out;
};

// gloss/xrefgloss marks store an island HANDLE as their raw value; marksInRange resolves it to
// slip text via a handle->text index built off the doc's gloss islands. Build the same index here
// so both sides' gloss values are comparable (facts.md's value-normalization step) — on today's
// record all gloss values are literal slip strings, so this only matters for a future migration.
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

// attributesAt's INLINE_TYPES reading at one doc-live offset, gloss handles resolved to slip text
// the same way marksInRange resolves them (`true` for a valueless mark).
const inlineAttrsAt = (doc: Doc, offset: number, slipByHandle: Map<string, string>): Map<string, string | true> => {
  const attrs = attributesAt(doc, offset);
  const out = new Map<string, string | true>();
  for (const type of INLINE_TYPES) {
    const raw = attrs[type];
    if (raw === undefined) continue;
    if (raw === true) { out.set(type, true); continue; }
    out.set(type, GLOSS_TYPES.has(type) ? (slipByHandle.get(String(raw)) ?? String(raw)) : String(raw));
  }
  return out;
};

const equivalent = (markValue: string | undefined, attrValue: string | true): boolean =>
  markValue === undefined ? attrValue === true : markValue === attrValue;

// ---- load the committed record once ----

const doc = loadDoc(readFileSync(join(dir, "base.json"), "utf8"), readAllTxns(dir));
const blocks = jsonToBlocks(serialize(doc));
const geoByMarker = new Map<string, BlockGeometry>();
for (const g of blockGeometries(doc)) geoByMarker.set(g.marker, g);
const slipByHandle = buildSlipByHandle(doc);

test("projection marks: the record loads and every block resolves to a known live geometry", () => {
  assert.ok(blocks.length > 0, "site/homepage.zettel projects at least one live block");
  for (const block of blocks) {
    assert.ok(geoByMarker.has(serializePositionId(block.marker)), `block marker ${serializePositionId(block.marker)} has live geometry`);
  }
});

test("projection marks: SOUNDNESS — every reported mark's covered text matches attributesAt at every live offset it spans", () => {
  const failures: string[] = [];
  for (const block of blocks) {
    const geo = geoByMarker.get(serializePositionId(block.marker))!;
    const textStart = geo.liveStart + 1;
    for (const m of block.inline.marks) {
      for (let k = m.from; k < m.to; k++) {
        const attrs = inlineAttrsAt(doc, textStart + k, slipByHandle);
        const attrValue = attrs.get(m.type);
        if (attrValue === undefined || !equivalent(m.value, attrValue)) {
          failures.push(
            `marker=${serializePositionId(block.marker)} type=${m.type} range=[${m.from},${m.to}) ` +
            `offset=${k} char=${JSON.stringify(block.inline.text.slice(k, k + 1))}: ` +
            `marksInRange says ${JSON.stringify(m.value ?? true)}, attributesAt says ${JSON.stringify(attrValue)}`,
          );
        }
      }
    }
  }
  assert.deepEqual(failures, [], `soundness violations:\n${failures.join("\n")}`);
});

test("projection marks: NO-DROP COMPLETENESS — every (type,value) attributesAt attests inside a block is present among that block's reported marks", () => {
  const failures: string[] = [];
  for (const block of blocks) {
    const geo = geoByMarker.get(serializePositionId(block.marker))!;
    const textStart = geo.liveStart + 1;
    for (let k = 0; k < block.inline.text.length; k++) {
      const attrs = inlineAttrsAt(doc, textStart + k, slipByHandle);
      for (const [type, value] of attrs) {
        const covered = block.inline.marks.some((m) => m.type === type && m.from <= k && k < m.to && equivalent(m.value, value));
        if (!covered) {
          failures.push(
            `marker=${serializePositionId(block.marker)} offset=${k} char=${JSON.stringify(block.inline.text.slice(k, k + 1))}: ` +
            `attributesAt attests type=${type} value=${JSON.stringify(value)} but no reported mark covers it`,
          );
        }
      }
    }
  }
  assert.deepEqual(failures, [], `no-drop completeness violations:\n${failures.join("\n")}`);
});

// ---- regression pin: the three named glosses (task-4.1-facts.md) land on the right words ----

test("projection marks: the three previously-mislocated/dropped glosses now cover the correct words", () => {
  const expectations: { needle: string; expectedText: string }[] = [
    { needle: "Orphaned markers are adopted", expectedText: "interpretation at read time" },
    { needle: "About the length of several novels", expectedText: "100,000-block document" },
    { needle: "An oracle is a second implementation", expectedText: "to a naive oracle." },
  ];
  for (const { needle, expectedText } of expectations) {
    let found = false;
    for (const block of blocks) {
      for (const m of block.inline.marks) {
        if (!GLOSS_TYPES.has(m.type) || typeof m.value !== "string" || !m.value.startsWith(needle)) continue;
        found = true;
        assert.equal(block.inline.text.slice(m.from, m.to), expectedText, `gloss starting ${JSON.stringify(needle)} covers ${JSON.stringify(expectedText)}`);
      }
    }
    assert.ok(found, `a gloss whose slip starts with ${JSON.stringify(needle)} is among the reported marks`);
  }
});

// ---- positive control (Fix 3): prove the clip-to-block path CLIPS, not drops ----
//
// The committed record has zero straddling (op, block) overlaps (task-4.1-facts.md), so
// marksInRange's clip branch (record.ts: `cs`/`ce` clamp) is genuinely reachable — any future
// edit that inserts a marker mid-mark-range (e.g. a live-editor paragraph split) produces exactly
// this shape — but currently dormant: no real data exercises it. Build a synthetic two-block doc
// with one "em" mark whose range spans the block boundary and assert BOTH blocks report it, each
// clipped to its own local range. This fails if the clip were ever reverted to the old
// containment-gate drop (`s >= from && e <= to`), which silently dropped a straddling mark
// entirely instead of clipping it.
test("projection marks: a mark straddling a block boundary is CLIPPED into both blocks, not dropped", () => {
  const straddling = buildDoc(
    marker({ agent: "s", counter: 0 }, "para"),
    text({ agent: "s", counter: 1 }, "hello"),
    marker({ agent: "s", counter: 10 }, "para"),
    text({ agent: "s", counter: 11 }, "world"),
  );
  // live offsets: 0=marker1, 1..5="hello", 6=marker2, 7..11="world" — the mark below spans [3,9),
  // straddling marker2 at offset 6.
  const cross = addMark(straddling, 3, 9, "em", { agent: "z", counter: 0 }).markOp;
  const synthetic: Doc = { store: straddling.store, markOps: [cross], unplaced: straddling.unplaced };

  const blocks = jsonToBlocks(serialize(synthetic));
  assert.equal(blocks.length, 2, "two blocks projected");

  const [block1, block2] = blocks;
  assert.equal(block1!.inline.text, "hello");
  assert.equal(block2!.inline.text, "world");

  assert.deepEqual(block1!.inline.marks, [{ type: "em", from: 2, to: 5 }], "block 1 reports the mark clipped to its own tail");
  assert.deepEqual(block2!.inline.marks, [{ type: "em", from: 0, to: 2 }], "block 2 reports the mark clipped to its own head");

  // assert real clipped text, not just non-empty ranges
  assert.equal(block1!.inline.text.slice(2, 5), "llo", "block 1's clipped range covers \"llo\"");
  assert.equal(block2!.inline.text.slice(0, 2), "wo", "block 2's clipped range covers \"wo\"");
});
