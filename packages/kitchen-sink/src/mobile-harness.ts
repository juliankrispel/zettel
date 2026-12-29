// Real-device & CJK IME test harness:
//   - Mounts a Zettel editor alongside an independent headless mirror fed only via `onCommit`
//     so every keystroke/composition asserts zero DOM/model/CRDT drift (`inSync === true`).
//   - Records every `beforeinput`, `composition*`, `keydown`, `input`, and `selectionchange`
//     event as replayable JSON (`window.__ZETTEL_HARNESS__.trace()`) for the capture-to-Vitest
//     regression flywheel.
import {
  createEditor, markAt, toHtml, toggleMark,
  type Editor, type PositionId,
} from "@zettel/editor";
import { blocks, fromMarkdown, kit, marks, setBlockType, toggleList } from "@zettel/kit";
import { outline } from "@zettel/editor/testing";

export interface RecordedEvent {
  readonly seq: number;
  readonly type: string;
  readonly inputType?: string;
  readonly data?: string | null;
  readonly key?: string;
  readonly isComposing?: boolean;
  readonly domText: string;
  readonly modelHtml: string;
}

export interface HarnessState {
  readonly html: string;
  readonly mirrorHtml: string;
  readonly inSync: boolean;
  readonly outline: string;
  readonly text: string;
  readonly eventCount: number;
  readonly visualViewportHeight: number;
}

export interface ZettelMobileHarness {
  reset(markdown?: string): HarnessState;
  state(): HarnessState;
  trace(): readonly RecordedEvent[];
  clearTrace(): void;
  placeCaret(blockIndex: number, offset: number): void;
  readonly editor: Editor;
}

declare global {
  interface Window {
    __ZETTEL_HARNESS__?: ZettelMobileHarness;
  }
}

const DEFAULT_MD = "First paragraph.\n\nSecond paragraph.";
const host = document.getElementById("editor")!;
const statusEl = document.getElementById("status")!;
const metaEl = document.getElementById("meta")!;
const toolbarEl = document.getElementById("toolbar")!;

let editor!: Editor;
let mirror!: Editor;
let traceLog: RecordedEvent[] = [];
let eventSeq = 0;

const htmlOf = (e: Editor): string => toHtml(e.doc, kit);

const readState = (): HarnessState => {
  const html = htmlOf(editor);
  const mirrorHtml = htmlOf(mirror);
  const inSync = html === mirrorHtml && outline(editor) === outline(mirror);
  const vh = Math.round(window.visualViewport?.height ?? window.innerHeight);
  statusEl.dataset["inSync"] = String(inSync);
  statusEl.textContent = inSync ? "in sync" : "DESYNC";
  metaEl.dataset["eventCount"] = String(traceLog.length);
  metaEl.dataset["visualViewportHeight"] = String(vh);
  metaEl.textContent = `events: ${traceLog.length} · vv: ${vh}px`;
  return {
    html,
    mirrorHtml,
    inSync,
    outline: outline(editor),
    text: host.textContent ?? "",
    eventCount: traceLog.length,
    visualViewportHeight: vh,
  };
};

const record = (ev: Event): void => {
  if (!editor) return;
  const base = {
    seq: ++eventSeq,
    type: ev.type,
    domText: host.textContent ?? "",
    modelHtml: htmlOf(editor),
  };
  if (ev instanceof InputEvent) {
    traceLog.push({ ...base, inputType: ev.inputType, data: ev.data, isComposing: ev.isComposing });
  } else if (ev instanceof CompositionEvent) {
    traceLog.push({ ...base, data: ev.data });
  } else if (ev instanceof KeyboardEvent) {
    traceLog.push({ ...base, key: ev.key, isComposing: ev.isComposing });
  } else {
    traceLog.push(base);
  }
  readState();
};

for (const type of ["beforeinput", "input", "compositionstart", "compositionupdate", "compositionend", "keydown"]) {
  host.addEventListener(type, record, true);
}
window.visualViewport?.addEventListener("resize", () => readState());

const mountFresh = (markdown = DEFAULT_MD): HarnessState => {
  editor?.destroy();
  mirror?.destroy();
  traceLog = [];
  eventSeq = 0;
  const seed = fromMarkdown(markdown);
  editor = createEditor({ ...kit, peer: "device", doc: seed }).mount(host);
  mirror = createEditor({ ...kit, peer: "mirror", doc: seed });
  editor.onCommit((txn) => {
    mirror.applyExternal(txn);
    readState();
  });
  editor.subscribe(() => readState());
  editor.onSelectionChange(refreshToolbar);
  refreshToolbar();
  return readState();
};

const buttons: { el: HTMLButtonElement; active?: () => boolean }[] = [];
const refreshToolbar = (): void => {
  if (!editor) return;
  for (const b of buttons) {
    if (b.active) b.el.setAttribute("aria-pressed", String(b.active()));
  }
};

const toolDefs: [string, string, () => void, (() => boolean)?][] = [
  ["bold", "Bold", () => { editor.run(toggleMark(marks.bold)); }, () => editor.state !== undefined && markAt(editor.state, marks.bold) === true],
  ["italic", "Italic", () => { editor.run(toggleMark(marks.italic)); }, () => editor.state !== undefined && markAt(editor.state, marks.italic) === true],
  ["h1", "H1", () => { editor.run(setBlockType(blocks.heading)); }],
  ["list", "List", () => { editor.run(toggleList); }],
  ["undo", "Undo", () => { editor.undo(); }],
  ["redo", "Redo", () => { editor.redo(); }],
  ["reset", "Reset", () => { mountFresh(); }],
  ["save-trace", "Send Trace", () => {
    const payload = {
      capturedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      state: readState(),
      trace: [...traceLog],
    };
    void fetch("/trace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then((res) => {
      metaEl.textContent = res.ok ? `saved ${traceLog.length} events to Mac!` : `save failed (${res.status})`;
    }, () => {
      void navigator.clipboard?.writeText(JSON.stringify(payload, null, 2));
      metaEl.textContent = `copied ${traceLog.length} events to clipboard`;
    });
  }],
];

for (const [id, label, act, active] of toolDefs) {
  const btn = toolbarEl.appendChild(document.createElement("button"));
  btn.type = "button";
  btn.dataset["tool"] = id;
  btn.textContent = label;
  btn.addEventListener("mousedown", (e) => e.preventDefault());
  btn.addEventListener("click", () => { act(); refreshToolbar(); readState(); });
  buttons.push(active ? { el: btn, active } : { el: btn });
}

const placeCaret = (blockIndex: number, offset: number): void => {
  const ids: PositionId[] = [...editor.doc.store.runs()].flatMap((r) => (r.kind === "marker" && !r.deleted ? [r.id] : []));
  const id = ids[blockIndex];
  if (id === undefined) throw new Error(`No block at index ${blockIndex}`);
  editor.select({ anchor: { block: id, offset } });
};

mountFresh();

window.__ZETTEL_HARNESS__ = {
  reset: (md) => mountFresh(md),
  state: () => readState(),
  trace: () => [...traceLog],
  clearTrace: () => { traceLog = []; eventSeq = 0; readState(); },
  placeCaret,
  get editor() { return editor; },
};
