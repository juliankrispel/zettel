#!/usr/bin/env node
// Reproducible 100k-character keystroke & remote-CRDT latency benchmark for Zettel.
// Measures p50 / p95 / p99 / max per-keystroke latency at the start, middle, and end of a ~100k
// char rich-text document (paragraphs, headings, lists, code, table, figure) for both:
//   1. Headless CRDT EditingSession (model + undo + projection)
//   2. Mounted DOM Editor (jsdom reconciliation + selection + full kit vocabulary)
//   3. Remote CRDT applyExternal (inbound collaborative transaction latency)
//
// Run: `pnpm bench:typing`
import { performance } from "node:perf_hooks";
import { JSDOM } from "jsdom";
import { createEditor, schemaOf } from "../packages/editor/src/index.ts";
import { createSession } from "../packages/editor-core/src/index.ts";
import { projector } from "../packages/projection/src/index.ts";
import { kit } from "../packages/kit/src/index.ts";
import { table } from "../packages/island-table/src/index.ts";
import { figure } from "../packages/island-figure/src/index.ts";
import { benchDoc } from "../packages/view-dom/demo/bench-typing-doc.ts";

const BLOCKS = 930; // ~100k characters with headings, lists, code, table, and figure
const WARMUP = 20;
const SAMPLES = 120;

const parsePid = (z) => {
  const sep = z.lastIndexOf(":");
  return { peer: z.slice(0, sep), counter: Number(z.slice(sep + 1)) };
};

const stats = (times) => {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: sorted[sorted.length - 1],
  };
};

const fmt = (ms) => `${ms.toFixed(2)} ms`;

const fixture = benchDoc(BLOCKS);
const totalChars = [...fixture.doc.store.runs()].reduce(
  (sum, r) => sum + (r.kind === "text" && !r.deleted ? r.text.length : 0),
  0,
);
const views = [...kit.views, table, figure];
const vocab = { ...kit, views };
const schema = schemaOf(vocab);

const targets = [
  ["start", parsePid(fixture.targets.start)],
  ["middle", parsePid(fixture.targets.middle)],
  ["end", parsePid(fixture.targets.end)],
];

console.log(
  `Zettel 100k-char typing benchmark (${fixture.blocks} blocks, ${totalChars.toLocaleString()} live chars, ${SAMPLES} samples/spot)\n`,
);

const rows = [];

// 1. Headless CRDT EditingSession + incremental Projector
for (const [spot, blockId] of targets) {
  const session = createSession({ doc: fixture.doc, schema, peer: `hl-${spot}` });
  const proj = projector(schema);
  proj.project(session.getDoc());
  session.select({ anchor: { block: blockId, offset: 10 } });
  for (let i = 0; i < WARMUP; i++) {
    session.type("a");
    proj.project(session.getDoc());
  }
  const times = [];
  for (let i = 0; i < SAMPLES; i++) {
    const t0 = performance.now();
    session.type(String.fromCharCode(97 + (i % 26)));
    proj.project(session.getDoc());
    times.push(performance.now() - t0);
  }
  rows.push({ label: `Headless CRDT + Projector (${spot})`, ...stats(times) });
}

// 2. Mounted DOM Editor (jsdom) + remote CRDT peer applyExternal
const dom = new JSDOM("<!doctype html><html><body><div id='a'></div><div id='b'></div></body></html>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.Node = dom.window.Node;
globalThis.Text = dom.window.Text;
globalThis.Range = dom.window.Range;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.InputEvent = dom.window.InputEvent;
globalThis.KeyboardEvent = dom.window.KeyboardEvent;
globalThis.CompositionEvent = dom.window.CompositionEvent;
globalThis.Event = dom.window.Event;

const mountedA = createEditor({ ...vocab, peer: "dom-a", doc: fixture.doc }).mount(document.getElementById("a"));
const mountedB = createEditor({ ...vocab, peer: "dom-b", doc: fixture.doc }).mount(document.getElementById("b"));
const txns = [];
mountedA.onCommit((t) => txns.push(t));

for (const [spot, blockId] of targets) {
  mountedA.select({ anchor: { block: blockId, offset: 10 } });
  for (let i = 0; i < WARMUP; i++) mountedA.type("x");
  txns.length = 0;
  const times = [];
  for (let i = 0; i < SAMPLES; i++) {
    const t0 = performance.now();
    mountedA.type(String.fromCharCode(97 + (i % 26)));
    times.push(performance.now() - t0);
  }
  rows.push({ label: `Mounted DOM Editor (${spot})`, ...stats(times) });

  const remoteTimes = [];
  for (const t of txns) {
    const t0 = performance.now();
    mountedB.applyExternal(t);
    remoteTimes.push(performance.now() - t0);
  }
  rows.push({ label: `Remote CRDT applyExternal (${spot})`, ...stats(remoteTimes) });
}

mountedA.destroy();
mountedB.destroy();

const col = Math.max(...rows.map((r) => r.label.length), 36);
console.log(`${"Benchmark".padEnd(col)}   ${"p50".padStart(9)}   ${"p95".padStart(9)}   ${"p99".padStart(9)}   ${"max".padStart(9)}`);
console.log("-".repeat(col + 48));
for (const r of rows) {
  console.log(
    `${r.label.padEnd(col)}   ${fmt(r.p50).padStart(9)}   ${fmt(r.p95).padStart(9)}   ${fmt(r.p99).padStart(9)}   ${fmt(r.max).padStart(9)}`,
  );
}
