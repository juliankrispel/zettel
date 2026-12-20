import { test, expect, type Page, type CDPSession } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Real-browser typing cost against ../demo/bench-typing.ts. Measure only; not part of the default
// e2e run (see bench-typing.config.ts). Each scenario loads a fresh page, places the caret
// outside the timing, then for every keystroke arms the page's timer, sends a real key through
// Playwright, and reads back keydown -> the second requestAnimationFrame (the next frame drawn).
// Results land in test-results/bench-typing/ at the repository root.

const OUT = fileURLToPath(new URL("../../../test-results/bench-typing/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const SIZES = [200, 2_000, 20_000] as const;
const WARMUP = 10;
const MEASURED = 60;

interface Sample { commit: number | null; subscribe: number | null; task: number; raf1: number; frame: number }
type Kind = "type" | "enter" | "join";
type Place = "start" | "middle" | "end" | "listItem" | "table";
interface Bench {
  n: number; blocks: number; domBlocks(): number; setup: { buildMs: number; mountMs: number };
  place(kind: Kind, where: Place, k: number): void; arm(): void; result(): Promise<Sample>;
}
// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & { __bench: Bench };

const SCENARIOS: readonly { name: string; kind: Kind; where: Place }[] = [
  { name: "type start", kind: "type", where: "start" },
  { name: "type middle", kind: "type", where: "middle" },
  { name: "type end", kind: "type", where: "end" },
  { name: "enter start", kind: "enter", where: "start" },
  { name: "enter middle", kind: "enter", where: "middle" },
  { name: "enter end", kind: "enter", where: "end" },
  { name: "backspace join middle", kind: "join", where: "middle" },
  { name: "type list item", kind: "type", where: "listItem" },
  { name: "type table cell", kind: "type", where: "table" },
];

const open = async (page: Page, n: number): Promise<{ blocks: number; domBlocks: number; buildMs: number; mountMs: number }> => {
  await page.goto(`/bench-typing.html?n=${n}`);
  await page.waitForFunction(() => window.__bench !== undefined, undefined, { timeout: 120_000 });
  return page.evaluate(() => ({ blocks: window.__bench.blocks, domBlocks: window.__bench.domBlocks(), ...window.__bench.setup }));
};

const frame = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

const CHARS = "abcdefghijklmnopqrstuvwxyz";
const key = async (page: Page, kind: Kind, k: number): Promise<void> => {
  if (kind === "type") await page.keyboard.type(CHARS[k % CHARS.length]!);
  else if (kind === "enter") await page.keyboard.press("Enter");
  else await page.keyboard.press("Backspace");
};

const keystrokes = async (page: Page, kind: Kind, where: Place, count: number, from = 0): Promise<Sample[]> => {
  const out: Sample[] = [];
  for (let k = from; k < from + count; k++) {
    await page.evaluate(([kd, w, i]) => window.__bench.place(kd as Kind, w as Place, i as number), [kind, where, k] as const);
    await frame(page);
    await page.evaluate(() => window.__bench.arm());
    await key(page, kind, k);
    out.push(await page.evaluate(() => window.__bench.result()));
  }
  return out;
};

const pct = (xs: readonly number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};
const stats = (xs: readonly number[]) => ({ median: pct(xs, 50), p90: pct(xs, 90), max: Math.max(...xs) });
const summary = (samples: readonly Sample[]) => ({
  frame: stats(samples.map((s) => s.frame)),
  task: stats(samples.map((s) => s.task)),
  commit: stats(samples.filter((s) => s.commit !== null).map((s) => s.commit!)),
  uncommitted: samples.filter((s) => s.commit === null).length,
});
const round = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (_k, v) => typeof v === "number" ? Math.round(v * 100) / 100 : v));

for (const n of SIZES) {
  test(`typing cost at ${n} blocks`, async ({ page }) => {
    const rows: unknown[] = [];
    for (const sc of SCENARIOS) {
      const setup = await open(page, n);
      await keystrokes(page, sc.kind, sc.where, WARMUP);
      const samples = await keystrokes(page, sc.kind, sc.where, MEASURED, WARMUP);
      const row = { n, scenario: sc.name, ...setup, ...summary(samples) };
      rows.push(round(row));
      console.log(JSON.stringify(round(row)));
      expect(row.uncommitted, `${sc.name} at ${n}: every keystroke commits`).toBe(0);
    }
    writeFileSync(`${OUT}/rows-${n}.json`, JSON.stringify(rows, null, 2));
  });
}

// Self time by class on the renderer main thread, from a devtools.timeline trace.
const CLASS: Record<string, string> = {
  EventDispatch: "script", FunctionCall: "script", TimerFire: "script", FireAnimationFrame: "script", RunMicrotasks: "script",
  "v8.compile": "script", "v8.run": "script", EvaluateScript: "script", "V8.Execute": "script", "v8.callFunction": "script",
  MinorGC: "gc", MajorGC: "gc", "V8.GCScavenger": "gc", "V8.GCFinalizeMC": "gc", "V8.GC_MC_BACKGROUND_MARKING": "gc", BlinkGC: "gc",
  UpdateLayoutTree: "style", RecalculateStyles: "style", ParseAuthorStyleSheet: "style",
  Layout: "layout", "LocalFrameView::layout": "layout",
  PrePaint: "paint", Paint: "paint", Layerize: "paint", UpdateLayer: "paint", UpdateLayerTree: "paint", Commit: "paint", CompositeLayers: "paint", PaintImage: "paint",
  HitTest: "other", ScheduleStyleRecalculation: "style", InvalidateLayout: "layout",
};

interface TraceEvent { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; args?: { name?: string; data?: { type?: string } } }

const breakdown = (events: readonly TraceEvent[], keystrokesTraced: number) => {
  const keydowns = events.filter((e) => e.name === "EventDispatch" && e.args?.data?.type === "keydown");
  const main = keydowns[0];
  if (main === undefined) return { error: "no keydown EventDispatch in trace" };
  const onMain = events.filter((e) => e.pid === main.pid && e.tid === main.tid && (e.ph === "X" || e.ph === "B" || e.ph === "E"));
  // Turn B/E pairs into complete events.
  const complete: { name: string; ts: number; end: number }[] = [];
  const open: TraceEvent[] = [];
  for (const e of [...onMain].sort((a, b) => a.ts - b.ts)) {
    if (e.ph === "X") complete.push({ name: e.name, ts: e.ts, end: e.ts + (e.dur ?? 0) });
    else if (e.ph === "B") open.push(e);
    else { for (let i = open.length - 1; i >= 0; i--) if (open[i]!.name === e.name) { complete.push({ name: e.name, ts: open[i]!.ts, end: e.ts }); open.splice(i, 1); break; } }
  }
  complete.sort((a, b) => a.ts - b.ts || b.end - a.end);
  const self: Record<string, number> = {}, byName: Record<string, number> = {};
  const stack: { name: string; end: number; childTime: number; ts: number }[] = [];
  let topLevel = 0;
  const close = (upTo: number): void => {
    while (stack.length > 0 && stack[stack.length - 1]!.end <= upTo) {
      const f = stack.pop()!;
      const s = (f.end - f.ts) - f.childTime;
      // An unclassified frame's self time goes to its nearest classified ancestor, else "other".
      let cls = CLASS[f.name];
      for (let i = stack.length - 1; cls === undefined && i >= 0; i--) cls = CLASS[stack[i]!.name];
      self[cls ?? "other"] = (self[cls ?? "other"] ?? 0) + s;
      byName[f.name] = (byName[f.name] ?? 0) + s;
      if (stack.length > 0) stack[stack.length - 1]!.childTime += f.end - f.ts;
      else topLevel += f.end - f.ts;
    }
  };
  for (const e of complete) { close(e.ts); stack.push({ name: e.name, end: e.end, childTime: 0, ts: e.ts }); }
  close(Infinity);
  const perKey = (x: number): number => x / 1000 / keystrokesTraced;
  const top = Object.entries(byName).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([name, us]) => ({ name, ms: perKey(us) }));
  return {
    keydowns: keydowns.length,
    mainThreadMsPerKey: perKey(topLevel),
    selfMsPerKey: Object.fromEntries(Object.entries(self).map(([k, v]) => [k, perKey(v)])),
    topEventsBySelf: top,
  };
};

const traceKeystrokes = async (page: Page, cdp: CDPSession, count: number): Promise<TraceEvent[]> => {
  const events: TraceEvent[] = [];
  // The protocol's types give each trace event as a map of strings; Chrome sends numbers (ts, pid, dur).
  cdp.on("Tracing.dataCollected", (d) => { events.push(...(d.value as unknown as TraceEvent[])); });
  const done = new Promise<void>((r) => cdp.once("Tracing.tracingComplete", () => r()));
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,disabled-by-default-devtools.timeline,v8,blink,blink.user_timing,disabled-by-default-v8.gc",
    transferMode: "ReportEvents",
  });
  await keystrokes(page, "type", "middle", count, WARMUP);
  await cdp.send("Tracing.end");
  await done;
  return events;
};

test("breakdown and CPU profiles", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const report: Record<string, unknown> = {};
  // A devtools.timeline trace of typing mid-document at 20,000 blocks: per keystroke, main-thread self time by class.
  await open(page, 20_000);
  await keystrokes(page, "type", "middle", WARMUP);
  const traced = 10;
  const events = await traceKeystrokes(page, cdp, traced);
  report["breakdown20k"] = breakdown(events, traced);
  console.log(JSON.stringify(round(report["breakdown20k"])));
  // CPU profiles of the same scenario at each size, then of Enter and of a Backspace join in the
  // middle at 20,000 blocks. Each profile spans exactly the MEASURED keystrokes.
  const profiled = async (n: number, kind: Kind, file: string, label: string): Promise<void> => {
    await open(page, n);
    await keystrokes(page, kind, "middle", WARMUP);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 50 });
    await cdp.send("Profiler.start");
    const samples = await keystrokes(page, kind, "middle", MEASURED, WARMUP);
    const { profile } = await cdp.send("Profiler.stop");
    await cdp.send("Profiler.disable");
    writeFileSync(`${OUT}/${file}.cpuprofile`, JSON.stringify(profile));
    report[label] = round(summary(samples));
  };
  for (const n of SIZES) await profiled(n, "type", `profile-${n}`, `profiled${n}`);
  await profiled(20_000, "enter", "profile-enter-20000", "profiledEnter20000");
  await profiled(20_000, "join", "profile-join-20000", "profiledJoin20000");
  // A rough phone proxy: the 20,000-block typing scenario with the CPU throttled 4x.
  await open(page, 20_000);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await keystrokes(page, "type", "middle", WARMUP);
  report["throttled4x20k"] = round(summary(await keystrokes(page, "type", "middle", MEASURED, WARMUP)));
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  report["browser"] = page.context().browser()?.version();
  console.log(JSON.stringify(round(report)));
  writeFileSync(`${OUT}/breakdown.json`, JSON.stringify(round(report), null, 2));
});
