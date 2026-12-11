import { createEditor } from "../../editor/src/index.js";
import { kit } from "../../kit/src/index.js";
import { table } from "@zettel/island-table";
import { figure } from "@zettel/island-figure";
import { benchDoc } from "./bench-typing-doc.js";

// The typing bench (../e2e/bench-typing.bench.ts): `createEditor(kit)`, with the table and figure
// views, on a generated document of `?n=` blocks. Timings are taken from outside the editor only:
// the keydown's own timeStamp, the editor's onCommit and subscribe callbacks, the end of the task
// the key ran in (a MessageChannel message posted from keydown), and two requestAnimationFrames.

const n = Number(new URLSearchParams(location.search).get("n") ?? "200");
const built0 = performance.now();
const bench = benchDoc(n);
const built1 = performance.now();
const host = document.getElementById("editor")!;
host.style.whiteSpace = "pre-wrap";
// `data-groups="100"` on the host groups its top-level blocks by 100 and skips rendering every
// group the caret is not near. The bench spec opens `?n=` only, so a page served for a grouped run
// says so on the host.
const groups = Number(host.dataset["groups"] ?? "0");
if (groups > 0) {
  const style = document.createElement("style");
  style.textContent = "[data-z-group]:not([data-z-near]) { content-visibility: auto; contain-intrinsic-size: auto 3000px; }";
  document.head.append(style);
}
const editor = createEditor({ ...kit, views: [...kit.views, table, figure], doc: bench.doc, peer: "user", ...(groups > 0 ? { groups: { size: groups } } : {}) });
editor.mount(host);
const mounted = performance.now();

interface Sample {
  /** keydown timeStamp -> the first onCommit callback, or null when nothing committed. */
  commit: number | null;
  /** keydown timeStamp -> the first subscribe callback. */
  subscribe: number | null;
  /** keydown timeStamp -> the end of the task the key ran in. */
  task: number;
  /** keydown timeStamp -> the first requestAnimationFrame callback. */
  raf1: number;
  /** keydown timeStamp -> the second requestAnimationFrame callback: the next frame is drawn. */
  frame: number;
}

let armed: { t0: number | null; commit: number | null; subscribe: number | null; task: number | null; done: Promise<Sample>; resolve: (s: Sample) => void } | null = null;

editor.onCommit(() => { if (armed && armed.t0 !== null && armed.commit === null) armed.commit = performance.now(); });
editor.subscribe(() => { if (armed && armed.t0 !== null && armed.subscribe === null) armed.subscribe = performance.now(); });

window.addEventListener("keydown", (e) => {
  const a = armed;
  if (a === null || a.t0 !== null) return;
  a.t0 = e.timeStamp;
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { a.task = performance.now(); };
  ch.port2.postMessage(null);
  requestAnimationFrame(() => {
    const r1 = performance.now();
    requestAnimationFrame(() => {
      const t0 = a.t0!;
      a.resolve({
        commit: a.commit === null ? null : a.commit - t0,
        subscribe: a.subscribe === null ? null : a.subscribe - t0,
        task: (a.task ?? r1) - t0,
        raf1: r1 - t0,
        frame: performance.now() - t0,
      });
    });
  });
}, { capture: true });

// The top-level block after `el` (before it when `backward`), across groups: a grouped editor's
// blocks are its groups' children.
const sibling = (el: Element, backward: boolean): Element | null => {
  const near = backward ? el.previousElementSibling : el.nextElementSibling;
  const group = el.parentElement;
  if (near !== null || group === null || !group.hasAttribute("data-z-group")) return near;
  const next = backward ? group.previousElementSibling : group.nextElementSibling;
  return next === null ? null : backward ? next.lastElementChild : next.firstElementChild;
};

// The block element whose data-z is `id`.
const block = (id: string): HTMLElement => {
  const el = host.querySelector<HTMLElement>(`[data-z="${id}"]`);
  if (el === null) throw new Error(`bench: no block ${id}`);
  return el;
};

// The text nodes under `el`, outside any island slot unless `el` is the slot.
const texts = (el: HTMLElement): Text[] => {
  const out: Text[] = [];
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = w.nextNode(); t !== null; t = w.nextNode()) out.push(t as Text);
  return out;
};

const caretIn = (el: HTMLElement, where: "middle" | "start"): void => {
  const ts = texts(el);
  if (ts.length === 0) throw new Error("bench: block has no text");
  let node = ts[0]!, offset = 0;
  if (where === "middle") {
    const total = ts.reduce((s, t) => s + t.length, 0);
    let want = total >> 1;
    for (const t of ts) { if (want <= t.length) { node = t; offset = want; break; } want -= t.length; }
  }
  (node.parentElement!.closest<HTMLElement>('[contenteditable="true"]') ?? host).focus();
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};

// A paragraph of text alone: no island in it.
const plainP = (el: Element | null): boolean =>
  el !== null && el.tagName === "P" && el.querySelector('[contenteditable="false"]') === null && texts(el as HTMLElement).length > 0;

// The data-z of up to `count` paragraphs from `id` on, walking forward, or backward for the end, taken
// before any is split so a split's new half is never picked.
const paragraphsFrom = (id: string, backward: boolean, count: number): string[] => {
  const out: string[] = [];
  let el: Element | null = block(id);
  while (el !== null && out.length < count) {
    if (plainP(el)) out.push(el.getAttribute("data-z")!);
    el = sibling(el, backward);
  }
  return out;
};
let enterTargets: string[] = [];

// The first paragraph after `id` whose previous sibling is a paragraph too: Backspace at its start joins them.
const joinable = (id: string): HTMLElement => {
  let el: Element | null = sibling(block(id), false);
  while (el !== null) {
    if (plainP(el) && plainP(sibling(el, true))) return el as HTMLElement;
    el = sibling(el, false);
  }
  throw new Error(`bench: nothing joinable after ${id}`);
};

const tableCell = (): HTMLElement => {
  const cell = block(bench.targets.table).querySelector<HTMLElement>("[data-z-slot] p, [data-z-slot]");
  if (cell === null) throw new Error("bench: no table cell");
  return cell;
};

type Place = "start" | "middle" | "end" | "listItem" | "table";

const api = {
  n,
  blocks: bench.blocks,
  targets: bench.targets,
  domBlocks: () => host.querySelectorAll("[data-z]").length,
  setup: { buildMs: built1 - built0, mountMs: mounted - built1 },
  /** Places the caret for keystroke `k` of a scenario; not measured. */
  place(kind: "type" | "enter" | "join", where: Place, k: number): void {
    if (kind === "type") {
      const el = where === "listItem" ? block(bench.targets.listItem) : where === "table" ? tableCell() : block(bench.targets[where]);
      if (k === 0) caretIn(el, "middle");
      return; // later keystrokes type on at the caret the last one left
    }
    if (kind === "enter") {
      if (k === 0) enterTargets = paragraphsFrom(bench.targets[where as "start" | "middle" | "end"], where === "end", 200);
      const id = enterTargets[k];
      if (id === undefined) throw new Error(`bench: no paragraph ${k} for Enter at ${where}`);
      caretIn(block(id), "middle");
      return;
    }
    caretIn(joinable(bench.targets.middle), "start");
  },
  /** Arms the next keydown's timing. */
  arm(): void {
    let resolve!: (s: Sample) => void;
    const done = new Promise<Sample>((r) => { resolve = r; });
    armed = { t0: null, commit: null, subscribe: null, task: null, done, resolve };
  },
  /** The armed keystroke's timing, once its next frame is drawn. */
  async result(): Promise<Sample> {
    const a = armed;
    if (a === null) throw new Error("bench: not armed");
    const s = await a.done;
    armed = null;
    return s;
  },
  text: (id: string) => block(id).textContent,
};

(window as unknown as { __bench: typeof api }).__bench = api;
