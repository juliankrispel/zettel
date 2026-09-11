// Run: node --import tsx docs/row106-fragmentation.ts [Insulin.zettel] [margin.zettel] [baseline.zettel]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import * as zlib from "node:zlib";
import { allRuns, serialize, deserialize, canonicalJson, runLength, serializePositionId,
  type Doc, type Run, type TextRun } from "../packages/model/src/index.ts";
import { registerCommentIsland } from "../packages/island-comment/src/index.ts";
import { registerFigureIsland } from "../packages/island-figure/src/index.ts";
import { readRecord } from "../tools/zettel-cli/src/read-record.ts";
import { readDir } from "../tools/zettel-cli/src/doc-io.ts";

registerCommentIsland();
registerFigureIsland();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ratio = (n: number, d: number) => d ? Number((n / d).toFixed(6)) : null;
const textRuns = (runs: readonly Run[]): TextRun[] => runs.filter((r): r is TextRun => r.kind === "text");
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
function bytes(s: string, chars: number) {
  const raw = Buffer.from(s);
  const compressed = typeof zlib.zstdCompressSync === "function"
    ? zlib.zstdCompressSync(raw, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 } })
    : zlib.brotliCompressSync(raw);
  const restored = typeof zlib.zstdCompressSync === "function"
    ? zlib.zstdDecompressSync(compressed) : zlib.brotliDecompressSync(compressed);
  assert.deepEqual(restored, raw);
  return { raw: raw.length, compressed: compressed.length,
    rawPerChar: ratio(raw.length, chars), compressedPerChar: ratio(compressed.length, chars) };
}
function stats(runs: readonly Run[]) {
  const text = textRuns(runs), live = text.filter(r => !r.deleted);
  const chars = sum(live.map(r => r.text.length));
  return { chars, julianChars: sum(live.filter(r => r.startId.agent === "julian").map(r => r.text.length)),
    deletedChars: sum(text.filter(r => r.deleted).map(r => r.text.length)),
    liveRuns: live.length, storedTextRuns: text.length,
    liveRunsPerChar: ratio(live.length, chars), storedTextRunsPerChar: ratio(text.length, chars),
    liveCharsInRuns20Plus: sum(live.filter(r => r.text.length >= 20).map(r => r.text.length)),
    positionIds: sum(runs.map(runLength)),
    textRunBytes: bytes(canonicalJson(text), chars) };
}
type Block = { handle: string; path: string; markerLive: boolean; runs: Run[] };
function blocksOf(doc: Doc, path = "root"): Block[] {
  const blocks: Block[] = [];
  let block: Block = { handle: "preamble", path, markerLive: true, runs: [] };
  blocks.push(block);
  const island = (r: Extract<Run, { kind: "island" }>) => {
    for (const [slot, child] of Object.entries(r.slots))
      blocks.push(...blocksOf(child, `${path}/${serializePositionId(r.id)}/${slot}`));
  };
  for (const r of allRuns(doc)) {
    if (r.kind === "marker") {
      block = { handle: serializePositionId(r.id), path, markerLive: !r.deleted, runs: [] };
      blocks.push(block);
    }
    block.runs.push(r);
    if (r.kind === "island") island(r);
  }
  for (const r of doc.unplaced.values()) island(r);
  return blocks.filter(b => b.runs.length > 0);
}
const human = (b: Block) => {
  const s = statsWithoutBytes(b);
  return b.markerLive && s.chars > 0 && s.julianChars * 2 > s.chars;
};
function statsWithoutBytes(b: Block) {
  const live = textRuns(b.runs).filter(r => !r.deleted);
  return { chars: sum(live.map(r => r.text.length)),
    julianChars: sum(live.filter(r => r.startId.agent === "julian").map(r => r.text.length)) };
}
function cohort(blocks: Block[]) {
  const measured = blocks.map(b => ({ handle: b.handle, path: b.path, markerLive: b.markerLive, ...stats(b.runs) }));
  const heavy = measured.filter(b => b.markerLive && b.chars > 0 && b.deletedChars > 0)
    .sort((a, b) => b.deletedChars - a.deletedChars || a.path.localeCompare(b.path) || a.handle.localeCompare(b.handle))
    .slice(0, 5);
  return { blocks: blocks.length, ...stats(blocks.flatMap(b => b.runs)), heavy };
}
function identity(r: ReturnType<typeof readDir>) {
  const ordered = [...r.txns].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { txnCount: ordered.length,
    bytesDigest: sha(r.baseJson + ordered.map(f => `\0${f.name}\0${f.json}`).join("")) };
}
function measure(dir: string) {
  const fail = (xs: readonly unknown[]) => assert.equal(xs.length, 0, JSON.stringify(xs));
  const record = readRecord(dir, { onQuarantine: fail, onSkips: fail });
  assert.equal(record.sealedAbsent.length, 0);
  const serialized = serialize(record.doc);
  assert.equal(serialize(deserialize(serialized)), serialized);
  const blocks = blocksOf(record.doc), runs = blocks.flatMap(b => b.runs);
  const s = stats(runs);
  const authors: Record<string, number> = {};
  for (const r of textRuns(runs).filter(r => !r.deleted))
    authors[r.startId.agent] = (authors[r.startId.agent] ?? 0) + r.text.length;
  const archive = record.baseJson + [...record.txns].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(f => f.json).join("");
  // Count historical text payloads, including island slots, exactly once at their text run object.
  let insertedChars = 0, insertedCharsInRuns20Plus = 0;
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if ("kind" in value && value.kind === "text" && "text" in value && typeof value.text === "string") {
      insertedChars += value.text.length;
      if (value.text.length >= 20) insertedCharsInRuns20Plus += value.text.length;
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(JSON.parse(record.baseJson));
  for (const f of record.txns) visit(JSON.parse(f.json));
  assert.deepEqual(identity(readDir(dir)), identity(record));
  return { ...identity(record), stateDigest: sha(serialized), authors, insertedChars, insertedCharsInRuns20Plus,
    archive: bytes(archive, s.chars), archivePerInsertedChar: bytes(archive, insertedChars),
    materializedState: bytes(serialized, s.chars), all: cohort(blocks),
    root: cohort(blocks.filter(b => b.path === "root")),
    human: cohort(blocks.filter(human)), humanRoot: cohort(blocks.filter(b => b.path === "root" && human(b))),
    humanBlocks: blocks.filter(human).map(b => ({ handle: b.handle, path: b.path, ...stats(b.runs) })) };
}

// Small independent check: split live runs, tombstones, UTF-16, strict-majority attribution,
// and nested slots must all survive counting without being double-counted.
const fixture = deserialize(JSON.stringify({ v: 1, markOps: [], runs: [
  { kind: "marker", id: { agent: "julian", counter: 0 }, markerType: "paragraph", attrs: {} },
  { kind: "text", startId: { agent: "julian", counter: 1 }, text: "a😀", attrs: {} },
  { kind: "text", startId: { agent: "agent/test", counter: 0 }, text: "x", attrs: {} },
  { kind: "text", startId: { agent: "julian", counter: 4 }, text: "old", deleted: true, attrs: {} },
  { kind: "island", id: { agent: "agent/test", counter: 1 }, islandType: "fixture", props: {}, slots: {
    body: { markOps: [], runs: [{ kind: "text", startId: { agent: "agent/test", counter: 2 }, text: "z", attrs: {} }] },
  } },
] }));
const fb = blocksOf(fixture), fs = stats(fb.flatMap(b => b.runs));
assert.deepEqual([fs.chars, fs.deletedChars, fs.liveRuns, fs.positionIds], [5, 3, 3, 10]);
assert.equal(fb.filter(human).length, 1);
assert.equal(human({ handle: "tie", path: "root", markerLive: true, runs: [
  { kind: "text", startId: { agent: "julian", counter: 0 }, text: "a", attrs: {} },
  { kind: "text", startId: { agent: "agent/test", counter: 0 }, text: "b", attrs: {} },
] }), false);

const inputs = [process.argv[2] ?? "/Users/juliankrispel/.local/share/zettel/held/Insulin.zettel",
  process.argv[3] ?? "docs/margin.zettel", ...process.argv.slice(4)].map(p => realpathSync(resolve(p)));
const snapshot = mkdtempSync(join(tmpdir(), "zettel-row106-"));
const results = inputs.map((source, i) => {
  const copy = join(snapshot, `${i}.zettel`);
  cpSync(source, copy, { recursive: true, errorOnExist: true, force: false });
  const result = measure(copy);
  return { source, copy, ...result };
});
console.log(JSON.stringify({ node: process.version,
  codec: typeof zlib.zstdCompressSync === "function" ? "zstd level 3" : "brotli default (zstd unavailable)",
  selfCheck: "passed", results }, null, 2));
